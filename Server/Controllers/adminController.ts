import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { erc20Abi, formatEther, formatUnits } from "viem";
import { getBasePublicClient } from "../Blockchain/baseRpc";
import { USDCAddress } from "../Blockchain/Constants";
import { getAdminJwtSecret } from "../Middlewares/adminAuthMiddleware";

const prisma = new PrismaClient();

const DEFAULT_TREASURY_ADDRESS = "0x8089B80372BF29F502Eb87Ec771E92f06A4FDc9f";
const TREASURY_ETH_MIN = 0.0002;
const TREASURY_USDC_MIN = 1;

type Period = "today" | "7d" | "30d" | "all";

function parsePeriod(raw: unknown): Period {
  const v = String(raw || "7d").toLowerCase();
  if (v === "today" || v === "7d" || v === "30d" || v === "all") return v;
  return "7d";
}

function getPeriodBounds(period: Period): {
  start: Date | null;
  prevStart: Date | null;
  prevEnd: Date | null;
  todayStart: Date;
} {
  const now = new Date();
  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );

  if (period === "all") {
    return { start: null, prevStart: null, prevEnd: null, todayStart };
  }
  if (period === "today") {
    const prevStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
    return { start: todayStart, prevStart, prevEnd: todayStart, todayStart };
  }
  const days = period === "30d" ? 30 : 7;
  const ms = days * 24 * 60 * 60 * 1000;
  const start = new Date(now.getTime() - ms);
  const prevStart = new Date(start.getTime() - ms);
  return { start, prevStart, prevEnd: start, todayStart };
}

function computeDeltaPct(current: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

function parseNumeric(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function buildDateLabels(days: number): string[] {
  const labels: string[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)
    );
    labels.push(d.toISOString().slice(0, 10));
  }
  return labels;
}

function toDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* 1. Auth                                                                    */
/* -------------------------------------------------------------------------- */

export async function adminLogin(req: Request, res: Response) {
  try {
    const configuredKey = process.env.ADMIN_API_KEY?.trim();
    if (!configuredKey) {
      return res.status(503).json({ error: "ADMIN_API_KEY is not configured on server" });
    }

    const providedKey = typeof req.body?.api_key === "string" ? req.body.api_key.trim() : "";
    if (!providedKey) {
      return res.status(400).json({ error: "api_key is required" });
    }

    const expectedHash = crypto.createHash("sha256").update(configuredKey).digest();
    const providedHash = crypto.createHash("sha256").update(providedKey).digest();
    if (!crypto.timingSafeEqual(expectedHash, providedHash)) {
      return res.status(401).json({ error: "Invalid API key" });
    }

    const expiresIn = 86400;
    const token = jwt.sign({ role: "admin", admin: true }, getAdminJwtSecret(), {
      expiresIn,
    });

    return res.status(200).json({ token, expires_in: expiresIn });
  } catch (error) {
    console.error("adminLogin error:", error);
    return res.status(500).json({ error: "Failed to authenticate admin" });
  }
}

/* -------------------------------------------------------------------------- */
/* 2. Treasury                                                                */
/* -------------------------------------------------------------------------- */

export async function adminGetTreasury(_req: Request, res: Response) {
  try {
    const address = (
      process.env.TREASURY_WALLET?.trim() || DEFAULT_TREASURY_ADDRESS
    ) as `0x${string}`;
    const client = getBasePublicClient();

    const [ethRaw, usdcRaw] = await Promise.all([
      client.getBalance({ address }),
      client.readContract({
        address: USDCAddress as `0x${string}`,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [address],
      }),
    ]);

    const ethBalance = Number(formatEther(ethRaw));
    const usdcBalance = Number(formatUnits(usdcRaw, 6));

    return res.status(200).json({
      address,
      network: "base-mainnet",
      usdc_balance: Number(usdcBalance.toFixed(6)),
      eth_balance: Number(ethBalance.toFixed(8)),
      usdc_contract: USDCAddress,
      alerts: {
        low_gas: ethBalance < TREASURY_ETH_MIN,
        low_usdc: usdcBalance < TREASURY_USDC_MIN,
      },
      thresholds: {
        eth_min: TREASURY_ETH_MIN,
        usdc_min: TREASURY_USDC_MIN,
      },
      updated_at: new Date().toISOString(),
      basescan_url: `https://basescan.org/address/${address}`,
    });
  } catch (error) {
    console.error("adminGetTreasury error:", error);
    return res.status(500).json({ error: "Failed to fetch treasury balances" });
  }
}

/* -------------------------------------------------------------------------- */
/* 3. Overview & Charts                                                       */
/* -------------------------------------------------------------------------- */

export async function adminGetOverview(req: Request, res: Response) {
  try {
    const period = parsePeriod(req.query.period);
    const { start, prevStart, prevEnd, todayStart } = getPeriodBounds(period);

    const dateFilter = (field: string) =>
      start ? { [field]: { gte: start } } : {};
    const prevDateFilter = (field: string) =>
      prevStart && prevEnd ? { [field]: { gte: prevStart, lt: prevEnd } } : null;

    const [
      totalUsers,
      kycPending,
      kycPendingToday,
      kycApprovedTotal,
      kycApprovedPeriod,
      kycApprovedPrev,
      kycApprovedToday,
      activeChamas,
      chamasPeriod,
      chamasPrev,
      chamasToday,
      activeGoals,
      goalsPeriod,
      goalsPrev,
      goalsToday,
      pretiumPeriodRows,
      pretiumPrevCount,
      pretiumTodayCount,
      paymentPeriodRows,
      paymentPrevCount,
      paymentTodayCount,
      payoutPeriodRows,
      payoutPrevCount,
      payoutTodayCount,
      goalContribPeriodRows,
      goalContribPrevCount,
      goalContribTodayCount,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({
        where: { kycStatus: { in: ["pending", "pending_review"] } },
      }),
      prisma.kycJob.count({
        where: {
          status: { in: ["pending", "processing"] },
          createdAt: { gte: todayStart },
        },
      }),
      prisma.user.count({ where: { kycStatus: "approved" } }),
      prisma.user.count({
        where: {
          kycStatus: "approved",
          ...(start ? { kycVerifiedAt: { gte: start } } : {}),
        },
      }),
      prevStart && prevEnd
        ? prisma.user.count({
            where: {
              kycStatus: "approved",
              kycVerifiedAt: { gte: prevStart, lt: prevEnd },
            },
          })
        : Promise.resolve(null),
      prisma.user.count({
        where: { kycStatus: "approved", kycVerifiedAt: { gte: todayStart } },
      }),
      prisma.chama.count({ where: { status: "active" } }),
      prisma.chama.count({
        where: { status: "active", ...dateFilter("createdAt") },
      }),
      prevStart && prevEnd
        ? prisma.chama.count({
            where: { status: "active", ...(prevDateFilter("createdAt") || {}) },
          })
        : Promise.resolve(null),
      prisma.chama.count({
        where: { status: "active", createdAt: { gte: todayStart } },
      }),
      prisma.goal.count({ where: { status: "active" } }),
      prisma.goal.count({
        where: { status: "active", ...dateFilter("createdAt") },
      }),
      prevStart && prevEnd
        ? prisma.goal.count({
            where: { status: "active", ...(prevDateFilter("createdAt") || {}) },
          })
        : Promise.resolve(null),
      prisma.goal.count({
        where: { status: "active", createdAt: { gte: todayStart } },
      }),
      prisma.pretiumTransaction.findMany({
        where: { status: "COMPLETE", ...dateFilter("createdAt") },
        select: { amount: true, cusdAmount: true },
      }),
      prevStart && prevEnd
        ? prisma.pretiumTransaction.count({
            where: { status: "COMPLETE", ...(prevDateFilter("createdAt") || {}) },
          })
        : Promise.resolve(null),
      prisma.pretiumTransaction.count({
        where: { status: "COMPLETE", createdAt: { gte: todayStart } },
      }),
      prisma.payment.findMany({
        where: dateFilter("doneAt"),
        select: { amount: true },
      }),
      prevStart && prevEnd
        ? prisma.payment.count({ where: prevDateFilter("doneAt") || {} })
        : Promise.resolve(null),
      prisma.payment.count({ where: { doneAt: { gte: todayStart } } }),
      prisma.payOut.findMany({
        where: dateFilter("doneAt"),
        select: { amount: true },
      }),
      prevStart && prevEnd
        ? prisma.payOut.count({ where: prevDateFilter("doneAt") || {} })
        : Promise.resolve(null),
      prisma.payOut.count({ where: { doneAt: { gte: todayStart } } }),
      prisma.goalContribution.findMany({
        where: dateFilter("createdAt"),
        select: { amount: true },
      }),
      prevStart && prevEnd
        ? prisma.goalContribution.count({ where: prevDateFilter("createdAt") || {} })
        : Promise.resolve(null),
      prisma.goalContribution.count({ where: { createdAt: { gte: todayStart } } }),
    ]);

    const successfulTxs =
      pretiumPeriodRows.length +
      paymentPeriodRows.length +
      payoutPeriodRows.length +
      goalContribPeriodRows.length;

    const prevSuccessfulTxs =
      pretiumPrevCount !== null &&
      paymentPrevCount !== null &&
      payoutPrevCount !== null &&
      goalContribPrevCount !== null
        ? pretiumPrevCount + paymentPrevCount + payoutPrevCount + goalContribPrevCount
        : null;

    const todaySuccessfulTxs =
      pretiumTodayCount + paymentTodayCount + payoutTodayCount + goalContribTodayCount;

    const volumeKes = pretiumPeriodRows.reduce(
      (sum, row) => sum + parseNumeric(row.amount),
      0
    );

    const volumeUsdc =
      paymentPeriodRows.reduce((s, r) => s + parseNumeric(r.amount), 0) +
      payoutPeriodRows.reduce((s, r) => s + parseNumeric(r.amount), 0) +
      goalContribPeriodRows.reduce((s, r) => s + parseNumeric(r.amount), 0);

    return res.status(200).json({
      period,
      kpis: {
        total_users: { value: totalUsers, delta_pct: null, today: 0 },
        new_signups: { value: 0, delta_pct: null, today: 0 },
        kyc_pending: { value: kycPending, delta_pct: null, today: kycPendingToday },
        kyc_approved: {
          value: period === "all" ? kycApprovedTotal : kycApprovedPeriod,
          delta_pct: computeDeltaPct(kycApprovedPeriod, kycApprovedPrev),
          today: kycApprovedToday,
        },
        active_chamas: {
          value: period === "all" ? activeChamas : chamasPeriod,
          delta_pct: computeDeltaPct(chamasPeriod, chamasPrev),
          today: chamasToday,
        },
        active_goals: {
          value: period === "all" ? activeGoals : goalsPeriod,
          delta_pct: computeDeltaPct(goalsPeriod, goalsPrev),
          today: goalsToday,
        },
        successful_txs: {
          value: successfulTxs,
          delta_pct: computeDeltaPct(successfulTxs, prevSuccessfulTxs),
          today: todaySuccessfulTxs,
        },
        volume_kes: Number(volumeKes.toFixed(2)),
        volume_usdc: Number(volumeUsdc.toFixed(2)),
      },
    });
  } catch (error) {
    console.error("adminGetOverview error:", error);
    return res.status(500).json({ error: "Failed to load overview" });
  }
}

export async function adminGetSignupsChart(req: Request, res: Response) {
  try {
    const period = parsePeriod(req.query.period);
    const days = period === "30d" ? 30 : period === "all" ? 90 : 7;
    const labels = buildDateLabels(days);
    const start = new Date(`${labels[0]}T00:00:00.000Z`);

    const kycApprovedUsers = await prisma.user.findMany({
      where: {
        kycStatus: "approved",
        kycVerifiedAt: { gte: start },
      },
      select: { kycVerifiedAt: true },
    });

    const kycByDay = new Map<string, number>();
    for (const u of kycApprovedUsers) {
      if (!u.kycVerifiedAt) continue;
      const key = toDayKey(u.kycVerifiedAt);
      kycByDay.set(key, (kycByDay.get(key) || 0) + 1);
    }

    return res.status(200).json({
      labels,
      series: {
        total_signups: labels.map(() => 0),
        kyc_approved: labels.map((l) => kycByDay.get(l) || 0),
      },
    });
  } catch (error) {
    console.error("adminGetSignupsChart error:", error);
    return res.status(500).json({ error: "Failed to load signups chart" });
  }
}

export async function adminGetTransactionsChart(req: Request, res: Response) {
  try {
    const period = parsePeriod(req.query.period);
    const days = period === "30d" ? 30 : period === "all" ? 90 : 7;
    const labels = buildDateLabels(days);
    const start = new Date(`${labels[0]}T00:00:00.000Z`);

    const [pretiumRows, paymentRows, payoutRows, goalContribRows] = await Promise.all([
      prisma.pretiumTransaction.findMany({
        where: { status: "COMPLETE", createdAt: { gte: start } },
        select: { createdAt: true, cusdAmount: true },
      }),
      prisma.payment.findMany({
        where: { doneAt: { gte: start } },
        select: { doneAt: true, amount: true },
      }),
      prisma.payOut.findMany({
        where: { doneAt: { gte: start } },
        select: { doneAt: true, amount: true },
      }),
      prisma.goalContribution.findMany({
        where: { createdAt: { gte: start } },
        select: { createdAt: true, amount: true },
      }),
    ]);

    const countByDay = new Map<string, number>();
    const volByDay = new Map<string, number>();

    const add = (date: Date, usdc: number) => {
      const key = toDayKey(date);
      countByDay.set(key, (countByDay.get(key) || 0) + 1);
      volByDay.set(key, (volByDay.get(key) || 0) + usdc);
    };

    for (const r of pretiumRows) add(r.createdAt, parseNumeric(r.cusdAmount));
    for (const r of paymentRows) add(r.doneAt, parseNumeric(r.amount));
    for (const r of payoutRows) add(r.doneAt, parseNumeric(r.amount));
    for (const r of goalContribRows) add(r.createdAt, parseNumeric(r.amount));

    return res.status(200).json({
      labels,
      series: {
        count: labels.map((l) => countByDay.get(l) || 0),
        volume_usdc: labels.map((l) => Number((volByDay.get(l) || 0).toFixed(2))),
      },
    });
  } catch (error) {
    console.error("adminGetTransactionsChart error:", error);
    return res.status(500).json({ error: "Failed to load transactions chart" });
  }
}

/* -------------------------------------------------------------------------- */
/* 4. Users                                                                   */
/* -------------------------------------------------------------------------- */

export async function adminGetUsers(req: Request, res: Response) {
  try {
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));
    const kycStatus = String(req.query.kycStatus || "all").trim();
    const search = String(req.query.search || "").trim();

    const where: any = {};
    if (kycStatus && kycStatus !== "all") {
      where.kycStatus = kycStatus;
    }
    if (search) {
      where.OR = [
        { email: { contains: search, mode: "insensitive" } },
        { userName: { contains: search, mode: "insensitive" } },
        { phoneE164: { contains: search, mode: "insensitive" } },
        { smartAddress: { contains: search, mode: "insensitive" } },
        { location: { contains: search, mode: "insensitive" } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { id: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          email: true,
          userName: true,
          phoneE164: true,
          smartAddress: true,
          location: true,
          kycTier: true,
          kycStatus: true,
          kycVerifiedAt: true,
          _count: {
            select: {
              chamas: true,
              createdGoals: true,
              payments: true,
              payOuts: true,
              pretiumTransactions: true,
              goalContributions: true,
              goalWithdrawals: true,
            },
          },
        },
      }),
    ]);

    const users = rows.map((u) => ({
      id: u.id,
      email: u.email,
      userName: u.userName,
      phoneE164: u.phoneE164,
      smartAddress: u.smartAddress,
      location: u.location,
      kycTier: u.kycTier,
      kycStatus: u.kycStatus,
      kycVerifiedAt: u.kycVerifiedAt,
      chama_count: u._count.chamas,
      goal_count: u._count.createdGoals,
      transaction_count:
        u._count.payments +
        u._count.payOuts +
        u._count.pretiumTransactions +
        u._count.goalContributions +
        u._count.goalWithdrawals,
    }));

    return res.status(200).json({ total, users });
  } catch (error) {
    console.error("adminGetUsers error:", error);
    return res.status(500).json({ error: "Failed to load users" });
  }
}

/* -------------------------------------------------------------------------- */
/* 5. KYC Submissions & Approval                                              */
/* -------------------------------------------------------------------------- */

export async function adminGetKycSubmissions(req: Request, res: Response) {
  try {
    const status = String(req.query.status || "all").trim();
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));

    const where =
      status && status !== "all" ? { job: { status } } : {};

    const [total, rows] = await Promise.all([
      prisma.kycSubmission.count({ where }),
      prisma.kycSubmission.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          jobId: true,
          userId: true,
          docType: true,
          country: true,
          firstName: true,
          lastName: true,
          dateOfBirth: true,
          phoneE164: true,
          flags: true,
          rejectReason: true,
          reviewedAt: true,
          createdAt: true,
          job: {
            select: {
              provider: true,
              status: true,
            },
          },
          user: {
            select: {
              email: true,
              userName: true,
              smartAddress: true,
              location: true,
              phoneE164: true,
            },
          },
        },
      }),
    ]);

    const submissions = rows.map((row) => ({
      id: row.id,
      jobId: row.jobId,
      userId: row.userId,
      provider: row.job.provider,
      status: row.job.status,
      docType: row.docType,
      country: row.country,
      firstName: row.firstName,
      lastName: row.lastName,
      dateOfBirth: row.dateOfBirth,
      phoneE164: row.phoneE164 || row.user.phoneE164,
      email: row.user.email,
      userName: row.user.userName,
      smartAddress: row.user.smartAddress,
      location: row.user.location,
      flags: Array.isArray(row.flags) ? row.flags : [],
      rejectReason: row.rejectReason,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
    }));

    return res.status(200).json({ total, submissions });
  } catch (error) {
    console.error("adminGetKycSubmissions error:", error);
    return res.status(500).json({ error: "Failed to load KYC submissions" });
  }
}

export async function adminApproveKycByJobId(req: Request, res: Response) {
  try {
    const jobId = String(req.params.jobId || "").trim();
    if (!jobId) {
      return res.status(400).json({ error: "jobId is required" });
    }

    const submission = await prisma.kycSubmission.findUnique({
      where: { jobId },
    });
    if (!submission) {
      return res.status(404).json({ error: "KYC submission not found" });
    }

    const now = new Date();
    const fullName = `${submission.firstName} ${submission.lastName}`.trim();

    await prisma.$transaction([
      prisma.kycJob.update({
        where: { jobId },
        data: { status: "approved" },
      }),
      prisma.kycSubmission.update({
        where: { jobId },
        data: { reviewedAt: now, rejectReason: null },
      }),
      prisma.user.update({
        where: { id: submission.userId },
        data: {
          kycStatus: "approved",
          kycTier: 2,
          kycVerifiedAt: now,
          kycDocumentType: submission.docType,
          kycFirstName: submission.firstName,
          kycLastName: submission.lastName,
          kycFullName: fullName,
          kycDateOfBirth: submission.dateOfBirth,
          kycDocumentNumber: submission.docNumberEnc,
          kycNationality: submission.country,
        },
      }),
    ]);

    return res.status(200).json({ ok: true, jobId, status: "approved" });
  } catch (error) {
    console.error("adminApproveKycByJobId error:", error);
    return res.status(500).json({ error: "Failed to approve KYC submission" });
  }
}

export async function adminRejectKycByJobId(req: Request, res: Response) {
  try {
    const jobId = String(req.params.jobId || "").trim();
    const reason =
      typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

    if (!jobId) {
      return res.status(400).json({ error: "jobId is required" });
    }
    if (!reason) {
      return res.status(400).json({ error: "Rejection reason is required" });
    }

    const submission = await prisma.kycSubmission.findUnique({
      where: { jobId },
    });
    if (!submission) {
      return res.status(404).json({ error: "KYC submission not found" });
    }

    await prisma.$transaction([
      prisma.kycJob.update({
        where: { jobId },
        data: { status: "rejected" },
      }),
      prisma.kycSubmission.update({
        where: { jobId },
        data: { rejectReason: reason, reviewedAt: new Date() },
      }),
      prisma.user.update({
        where: { id: submission.userId },
        data: { kycStatus: "rejected" },
      }),
    ]);

    return res.status(200).json({ ok: true, jobId, status: "rejected" });
  } catch (error) {
    console.error("adminRejectKycByJobId error:", error);
    return res.status(500).json({ error: "Failed to reject KYC submission" });
  }
}

/* -------------------------------------------------------------------------- */
/* 6. Transactions                                                            */
/* -------------------------------------------------------------------------- */

type UnifiedTransaction = {
  id: number;
  source:
    | "pretium"
    | "chama_payment"
    | "chama_payout"
    | "goal_contribution"
    | "goal_withdrawal";
  transactionCode: string | null;
  user_email: string | null;
  user_name: string | null;
  type: string;
  isOnramp: boolean | null;
  status: "completed" | "pending" | "failed";
  amount_kes: number | null;
  amount_usdc: number | null;
  walletAddress: string | null;
  tx_hash: string | null;
  basescan_tx_url: string | null;
  created_at: string;
};

function mapPretiumStatus(raw: string): "completed" | "pending" | "failed" {
  const s = (raw || "").toUpperCase();
  if (s === "COMPLETE" || s === "COMPLETED") return "completed";
  if (s === "FAILED" || s === "CANCELLED" || s === "ERROR") return "failed";
  return "pending";
}

function basescanTxUrl(hash: string | null | undefined): string | null {
  if (!hash || !hash.startsWith("0x")) return null;
  return `https://basescan.org/tx/${hash}`;
}

export async function adminGetTransactions(req: Request, res: Response) {
  try {
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));
    const sourceFilter = String(req.query.source || "all").trim();
    const statusFilter = String(req.query.status || "all").trim();
    const period = parsePeriod(req.query.period || "all");
    const { start } = getPeriodBounds(period);

    const includeSource = (src: string) =>
      sourceFilter === "all" || sourceFilter === src;

    const dateWhere = (field: string) => (start ? { [field]: { gte: start } } : {});

    const [pretiumRows, paymentRows, payoutRows, goalContribRows, goalWithdrawRows] =
      await Promise.all([
        includeSource("pretium")
          ? prisma.pretiumTransaction.findMany({
              where: dateWhere("createdAt"),
              orderBy: { createdAt: "desc" },
              take: 500,
              include: {
                user: { select: { email: true, userName: true, smartAddress: true } },
              },
            })
          : Promise.resolve([]),
        includeSource("chama_payment")
          ? prisma.payment.findMany({
              where: dateWhere("doneAt"),
              orderBy: { doneAt: "desc" },
              take: 500,
              include: {
                user: { select: { email: true, userName: true, smartAddress: true } },
              },
            })
          : Promise.resolve([]),
        includeSource("chama_payout")
          ? prisma.payOut.findMany({
              where: dateWhere("doneAt"),
              orderBy: { doneAt: "desc" },
              take: 500,
              include: {
                user: { select: { email: true, userName: true, smartAddress: true } },
              },
            })
          : Promise.resolve([]),
        includeSource("goal_contribution")
          ? prisma.goalContribution.findMany({
              where: dateWhere("createdAt"),
              orderBy: { createdAt: "desc" },
              take: 500,
              include: {
                contributorUser: {
                  select: { email: true, userName: true, smartAddress: true },
                },
              },
            })
          : Promise.resolve([]),
        includeSource("goal_withdrawal")
          ? prisma.goalWithdrawal.findMany({
              where: dateWhere("createdAt"),
              orderBy: { createdAt: "desc" },
              take: 500,
              include: {
                creator: { select: { email: true, userName: true, smartAddress: true } },
              },
            })
          : Promise.resolve([]),
      ]);

    const unified: UnifiedTransaction[] = [];

    for (const r of pretiumRows) {
      unified.push({
        id: r.id,
        source: "pretium",
        transactionCode: r.transactionCode,
        user_email: r.user?.email ?? null,
        user_name: r.user?.userName ?? null,
        type: r.isOnramp ? "onramp" : "offramp",
        isOnramp: r.isOnramp,
        status: mapPretiumStatus(r.status),
        amount_kes: parseNumeric(r.amount),
        amount_usdc: r.cusdAmount !== null ? parseNumeric(r.cusdAmount) : null,
        walletAddress: r.walletAddress || r.user?.smartAddress || null,
        tx_hash: r.blockchainTxHash ?? null,
        basescan_tx_url: basescanTxUrl(r.blockchainTxHash),
        created_at: r.createdAt.toISOString(),
      });
    }

    for (const r of paymentRows) {
      unified.push({
        id: r.id,
        source: "chama_payment",
        transactionCode: null,
        user_email: r.user?.email ?? null,
        user_name: r.user?.userName ?? null,
        type: r.description || "chama_payment",
        isOnramp: null,
        status: "completed",
        amount_kes: null,
        amount_usdc: parseNumeric(r.amount),
        walletAddress: r.sender || r.user?.smartAddress || null,
        tx_hash: r.txHash,
        basescan_tx_url: basescanTxUrl(r.txHash),
        created_at: r.doneAt.toISOString(),
      });
    }

    for (const r of payoutRows) {
      unified.push({
        id: r.id,
        source: "chama_payout",
        transactionCode: null,
        user_email: r.user?.email ?? null,
        user_name: r.user?.userName ?? null,
        type: "chama_payout",
        isOnramp: null,
        status: "completed",
        amount_kes: null,
        amount_usdc: parseNumeric(r.amount),
        walletAddress: r.receiver || r.user?.smartAddress || null,
        tx_hash: r.txHash ?? null,
        basescan_tx_url: basescanTxUrl(r.txHash),
        created_at: r.doneAt.toISOString(),
      });
    }

    for (const r of goalContribRows) {
      unified.push({
        id: r.id,
        source: "goal_contribution",
        transactionCode: r.pretiumTxCode ?? null,
        user_email: r.contributorUser?.email ?? null,
        user_name: r.contributorUser?.userName ?? r.guestDisplayName ?? null,
        type: r.isGuest ? "goal_guest_contribution" : "goal_contribution",
        isOnramp: null,
        status: "completed",
        amount_kes: null,
        amount_usdc: parseNumeric(r.amount),
        walletAddress: r.contributorAddress || r.contributorUser?.smartAddress || null,
        tx_hash: r.txHash,
        basescan_tx_url: basescanTxUrl(r.txHash),
        created_at: r.createdAt.toISOString(),
      });
    }

    for (const r of goalWithdrawRows) {
      unified.push({
        id: r.id,
        source: "goal_withdrawal",
        transactionCode: null,
        user_email: r.creator?.email ?? null,
        user_name: r.creator?.userName ?? null,
        type: `goal_withdrawal_${r.mode}`,
        isOnramp: null,
        status: "completed",
        amount_kes: null,
        amount_usdc: parseNumeric(r.amount),
        walletAddress: r.creator?.smartAddress ?? null,
        tx_hash: r.txHash,
        basescan_tx_url: basescanTxUrl(r.txHash),
        created_at: r.createdAt.toISOString(),
      });
    }

    const filtered =
      statusFilter && statusFilter !== "all"
        ? unified.filter((t) => t.status === statusFilter)
        : unified;

    filtered.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const total = filtered.length;
    const startIdx = (page - 1) * limit;
    const transactions = filtered.slice(startIdx, startIdx + limit);

    return res.status(200).json({ total, transactions });
  } catch (error) {
    console.error("adminGetTransactions error:", error);
    return res.status(500).json({ error: "Failed to load transactions" });
  }
}

/* -------------------------------------------------------------------------- */
/* 7. Marketing (Optional)                                                    */
/* -------------------------------------------------------------------------- */

export async function adminGetMarketingSources(req: Request, res: Response) {
  const period = parsePeriod(req.query.period);
  return res.status(200).json({ period, sources: [] });
}

export async function adminGetMarketingFunnel(req: Request, res: Response) {
  const period = parsePeriod(req.query.period);
  return res.status(200).json({ period, steps: [] });
}

export async function adminGetMarketingChart(req: Request, res: Response) {
  const period = parsePeriod(req.query.period);
  const days = period === "30d" ? 30 : period === "all" ? 90 : 7;
  const labels = buildDateLabels(days);
  return res.status(200).json({
    labels,
    series: {
      visits: labels.map(() => 0),
      signups: labels.map(() => 0),
    },
    by_source: {},
  });
}

