import { Router } from "express";
import { requireAdminToken } from "../Middlewares/adminAuthMiddleware";
import {
  adminApproveKycByJobId,
  adminGetKycSubmissions,
  adminGetMarketingChart,
  adminGetMarketingFunnel,
  adminGetMarketingSources,
  adminGetOverview,
  adminGetSignupsChart,
  adminGetTransactions,
  adminGetTransactionsChart,
  adminGetTreasury,
  adminGetUsers,
  adminLogin,
  adminRejectKycByJobId,
} from "../Controllers/adminController";

const adminRoutes = Router();

// Public admin login (validates ADMIN_API_KEY)
adminRoutes.post("/auth/login", adminLogin as any);

// All remaining /admin/* routes require a valid admin bearer token
adminRoutes.use(requireAdminToken);

// Treasury
adminRoutes.get("/treasury", adminGetTreasury as any);

// Overview & Charts
adminRoutes.get("/overview", adminGetOverview as any);
adminRoutes.get("/charts/signups", adminGetSignupsChart as any);
adminRoutes.get("/charts/transactions", adminGetTransactionsChart as any);
adminRoutes.get("/charts/marketing", adminGetMarketingChart as any);

// Users
adminRoutes.get("/users", adminGetUsers as any);

// KYC Submissions & Approval
adminRoutes.get("/kyc", adminGetKycSubmissions as any);
adminRoutes.post("/kyc/:jobId/approve", adminApproveKycByJobId as any);
adminRoutes.post("/kyc/:jobId/reject", adminRejectKycByJobId as any);

// Transactions
adminRoutes.get("/transactions", adminGetTransactions as any);

// Marketing (Optional)
adminRoutes.get("/marketing/sources", adminGetMarketingSources as any);
adminRoutes.get("/marketing/funnel", adminGetMarketingFunnel as any);

export default adminRoutes;

