import { parsePagination, paginationDocs } from '../../lib/pagination.js';

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

const GOVERNANCE_ID_FIELDS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

function getAuthenticatedWalletAddress(req) {
  return req.user?.address ?? null;
}

function extractGovernanceContext(req) {
  const sources = [req.governanceContext, req.governance, req.body, req.query, req.params];
  const context = {};
  for (const field of GOVERNANCE_ID_FIELDS) {
    for (const source of sources) {
      const value = source?.[field];
      if (value !== undefined && value !== null && value !== '') {
        context[field] = value;
        break;
      }
    }
  }
  return context;
}

function attachGovernanceContext(req, res, next) {
  req.governanceContext = extractGovernanceContext(req);
  return next();
}

function sendError(req, res, status, code, message) {
  const governanceContext = req.governanceContext ?? extractGovernanceContext(req);
  req.governanceContext = governanceContext;
  return res.status(status).json({
    error: { code, message },
    governanceContext,
  });
}

function requireWalletAddress(req, res, next) {
  if (getAuthenticatedWalletAddress(req)) {
    return next();
  }

  return sendError(
    req,
    res,
    403,
    'WALLET_NOT_LINKED',
    'Authenticated user is not linked to a wallet address.'
  );
}

function authorizeAddressAccess(getRequestedAddress) {
  return (req, res, next) => {
    const authenticatedAddress = getAuthenticatedWalletAddress(req);
    if (!authenticatedAddress) {
      return sendError(
        req,
        res,
        403,
        'WALLET_NOT_LINKED',
        'Authenticated user is not linked to a wallet address.'
      );
    }

    const requestedAddress = getRequestedAddress(req);
    if (!requestedAddress) {
      return sendError(req, res, 400, 'ADDRESS_REQUIRED', 'Stellar address is required.');
    }

    if (!STELLAR_ADDRESS_RE.test(requestedAddress)) {
      return sendError(req, res, 400, 'INVALID_ADDRESS', 'Invalid Stellar address');
    }

    if (requestedAddress !== authenticatedAddress) {
      return sendError(
        req,
        res,
        403,
        'ADDRESS_FORBIDDEN',
        'Forbidden: cannot access another wallet address.'
      );
    }

    return next();
  };
}

function authorizePagination(req, res, next) {
  let pagination;
  try {
    pagination = parsePagination(req.query, { maxLimit: paginationDocs.maxLimit });
  } catch (err) {
    return sendError(
      req,
      res,
      400,
      'INVALID_PAGINATION',
      err?.message || 'Invalid pagination parameters.'
    );
  }

  if (!pagination || !Number.isInteger(pagination.page) || !Number.isInteger(pagination.limit)) {
    return sendError(req, res, 400, 'INVALID_PAGINATION', 'Invalid pagination parameters.');
  }

  req.pagination = {
    page: pagination.page,
    limit: pagination.limit,
    skip: pagination.skip ?? (pagination.page - 1) * pagination.limit,
  };
  req.paginationMeta = {
    page: req.pagination.page,
    limit: req.pagination.limit,
    skip: req.pagination.skip,
  };

  return next();
}

function handleAuthorizationDependencyFailure(req, res, err) {
  const message =
    err?.message || 'Authorization dependency is unavailable. Please retry later.';
  return sendError(req, res, 503, 'AUTHORIZATION_UNAVAILABLE', message);
}

const authorizeParamAddress = (paramName = 'address') =>
  authorizeAddressAccess((req) => req.params?.[paramName]);

const authorizeBodyAddress = (fieldName = 'address') =>
  authorizeAddressAccess((req) => req.body?.[fieldName]);

export {
  STELLAR_ADDRESS_RE,
  attachGovernanceContext,
  authorizeAddressAccess,
  authorizeBodyAddress,
  authorizePagination,
  authorizeParamAddress,
  extractGovernanceContext,
  getAuthenticatedWalletAddress,
  handleAuthorizationDependencyFailure,
  requireWalletAddress,
  sendError,
};
