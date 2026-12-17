import multer from 'multer';
import prisma from '../../lib/prisma.js';
import ipfsService from '../../services/ipfsService.js';
import { broadcastToDispute } from '../websocket/handlers.js';
import virusScanMiddleware from '../../middleware/virusScanner.js';

const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || String(10 * 1024 * 1024), 10);
const MAX_FILES = parseInt(process.env.MAX_FILES || '5', 10);

// Pagination bounds for upload metadata/listing paths.
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 10000;

/**
 * Parse and validate pagination query parameters with hard upper bounds.
 * Returns { page, pageSize } or { error } when input is invalid/oversized.
 */
export function parsePagination(query = {}) {
  const rawPage = query.page;
  const rawPageSize = query.pageSize ?? query.limit;

  const page = rawPage === undefined ? 1 : Number(rawPage);
  const pageSize = rawPageSize === undefined ? DEFAULT_PAGE_SIZE : Number(rawPageSize);

  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return {
      error: {
        status: 400,
        code: 'INVALID_PAGINATION',
        message: `page must be an integer between 1 and ${MAX_PAGE}.`,
      },
    };
  }

  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    return {
      error: {
        status: 400,
        code: 'INVALID_PAGINATION',
        message: `pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}.`,
      },
    };
  }

  return { page, pageSize };
}

/**
 * Express middleware enforcing pagination bounds on upload metadata/listing routes.
 * Rejects invalid or oversized values with a clear error envelope.
 */
export function validatePagination(req, res, next) {
  const result = parsePagination(req.query);
  if (result.error) {
    return res.status(result.error.status).json({
      error: {
        code: result.error.code,
        message: result.error.message,
        maxPage: MAX_PAGE,
        maxPageSize: MAX_PAGE_SIZE,
      },
    });
  }
  req.pagination = result;
  next();
}

/**
 * Extract governance identifiers (policy, approval, dispute, audit) from the
 * request so they remain available to downstream handlers at the upload boundary.
 */
function extractGovernanceContext(req) {
  return {
    policyId: req.body?.policyId ?? req.headers['x-policy-id'] ?? null,
    approvalId: req.body?.approvalId ?? req.headers['x-approval-id'] ?? null,
    disputeId: req.dispute?.id ?? req.params?.id ?? req.body?.disputeId ?? null,
    auditId: req.body?.auditId ?? req.headers['x-audit-id'] ?? null,
  };
}

const storage = multer.memoryStorage();

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'application/zip',
]);

const fileFilter = (_req, file, cb) => {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    return cb(
      Object.assign(new Error(`File type ${file.mimetype} is not allowed`), {
        code: 'LIMIT_FILE_TYPE',
      }),
      false,
    );
  }
  cb(null, true);
};

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
  fileFilter,
});

/**
 * Express error handler for multer errors.
 * Must be used as the last middleware in the upload chain.
 * All errors are returned in the standard { error: { code, message } } envelope.
 */
export function handleUploadError(err, _req, res, next) {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      error: {
        code: 'FILE_TOO_LARGE',
        message: `File size exceeds the ${MAX_FILE_SIZE / (1024 * 1024)} MB limit.`,
      },
    });
  }
  if (err.code === 'LIMIT_FILE_COUNT') {
    return res.status(400).json({
      error: {
        code: 'TOO_MANY_FILES',
        message: `Too many files attached. Maximum allowed is ${MAX_FILES}.`,
      },
    });
  }
  if (err.code === 'LIMIT_FILE_TYPE') {
    return res.status(415).json({
      error: {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: err.message,
        allowedTypes: [...ALLOWED_MIME_TYPES],
      },
    });
  }
  next(err);
}

const ipfsUploadMiddleware = async (req, res, next) => {
  if (!req.files || req.files.length === 0) return next();

  const governance = extractGovernanceContext(req);
  const disputeId = governance.disputeId;

  try {
    const uploadResults = await Promise.all(
      req.files.map(async (file, index) => {
        // Broadcast per-file progress via WebSocket
        if (disputeId) {
          broadcastToDispute(disputeId, {
            type: 'upload_progress',
            filename: file.originalname,
            index,
            total: req.files.length,
          });
        }

        const ipfsResult = await ipfsService.pinFile(file.buffer);

        let thumbnailCid = null;
        if (ipfsService.isImage(file.mimetype)) {
          const thumbnailBuffer = await ipfsService.generateThumbnail(file.buffer, file.mimetype);
          if (thumbnailBuffer) {
            const thumbResult = await ipfsService.pinFile(thumbnailBuffer);
            thumbnailCid = thumbResult.cid;
          }
        }

        const metadata = await ipfsService.getFileMetadata(
          file.buffer,
          file.originalname,
          file.mimetype,
        );

        return {
          fieldname: file.fieldname,
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
          ipfsCid: ipfsResult.cid,
          thumbnailCid,
          metadata,
          governance,
        };
      }),
    );

    req.ipfsUploadResults = uploadResults;
    req.governanceContext = governance;
    next();
  } catch (error) {
    console.error('IPFS upload error:', error, { governance });
    // Do not silently drop uploaded data: surface the failure with governance
    // identifiers so operators can reconcile and retry.
    res.status(500).json({
      error: {
        code: 'IPFS_UPLOAD_FAILED',
        message: 'Unable to upload files to IPFS',
        governance,
      },
    });
  }
};

const validateDisputeAccess = async (req, res, next) => {
  const { id } = req.params;
  const userId = req.user?.userId;

  if (!userId) return res.status(401).json({ error: 'User not authenticated' });

  try {
    // Resolve wallet address from DB — JWT payload only carries userId
    const userProfile = await prisma.userProfile.findFirst({
      where: { userId },
      select: { walletAddress: true },
    });
    const userAddress = userProfile?.walletAddress ?? null;

    const dispute = await prisma.dispute.findFirst({
      where: { id: parseInt(id), tenantId: req.tenant.id },
      include: { escrow: true },
    });

    if (!dispute) return res.status(404).json({ error: 'Dispute not found' });

    const isParticipant =
      userAddress &&
      (dispute.raisedByAddress === userAddress ||
        dispute.escrow.clientAddress === userAddress ||
        dispute.escrow.freelancerAddress === userAddress);
    const isAdmin = req.user?.role === 'admin' || req.user?.role === 'arbiter';

    if (!isParticipant && !isAdmin) {
      const governance = extractGovernanceContext(req);
      return res.status(403).json({
        error: {
          code: 'ACCESS_DENIED',
          message: 'Access denied',
          governance,
        },
      });
    }

    req.dispute = dispute;
    req.userAddress = userAddress;
    req.governanceContext = extractGovernanceContext(req);
    next();
  } catch (error) {
    console.error('Dispute access validation error:', error);
    const governance = extractGovernanceContext(req);
    res.status(500).json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        governance,
      },
    });
  }
};

export const uploadEvidence = [
  upload.array('files', MAX_FILES),
  handleUploadError,
  validateDisputeAccess,
  virusScanMiddleware,
  ipfsUploadMiddleware,
];

export const uploadEvidenceList = [validatePagination];

export const uploadSingleFile = upload.single('file');
export const uploadMultipleFiles = upload.array('files', MAX_FILES);
