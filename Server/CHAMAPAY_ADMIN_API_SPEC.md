# ChamaPay Admin Dashboard — Server API Specification

This document defines the endpoints that `admin-dashboard` expects from the ChamaPay server (`API_URL`).
All `/admin/*` requests (except `/admin/auth/login`) include:

```http
Authorization: Bearer <token>
Content-Type: application/json
```

> **Security rule:** Never return sensitive fields (`hashedPassphrase`, `hashedPrivkey`, `kycDocumentNumber`, `docNumberEnc`, `docNumberHash`, `frontKey`, `backKey`, `selfieKey`, `expoPushToken`).

---

## 1. Auth

### `POST /admin/auth/login`
Validates `api_key` against `process.env.ADMIN_API_KEY` and returns a signed/opaque bearer token.

**Request:**
```json
{ "api_key": "..." }
```

**Response (`200`):**
```json
{ "token": "<jwt_or_session_token>", "expires_in": 86400 }
```

---

## 2. Treasury

### `GET /admin/treasury`
Reads live USDC + ETH balances on **Base mainnet** for the ChamaPay treasury wallet:
- **Address:** `0x8089B80372BF29F502Eb87Ec771E92f06A4FDc9f`
- **Network:** `base-mainnet`
- **USDC Contract (Base):** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`

**Response (`200`):**
```json
{
  "address": "0x8089B80372BF29F502Eb87Ec771E92f06A4FDc9f",
  "network": "base-mainnet",
  "usdc_balance": 1250.5,
  "eth_balance": 0.015,
  "usdc_contract": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "alerts": { "low_gas": false, "low_usdc": false },
  "thresholds": { "eth_min": 0.0002, "usdc_min": 1 },
  "updated_at": "2026-12-06T17:00:00.000Z",
  "basescan_url": "https://basescan.org/address/0x8089B80372BF29F502Eb87Ec771E92f06A4FDc9f"
}
```

---

## 3. Overview & Charts

### `GET /admin/overview?period=today|7d|30d|all`
Aggregates KPIs from `User`, `KycJob`, `Chama`, `Goal`, `PretiumTransaction`, `Payment`, and `GoalContribution`.

**Response (`200`):**
```json
{
  "period": "7d",
  "kpis": {
    "total_users": { "value": 420, "delta_pct": 12.4, "today": 8 },
    "new_signups": { "value": 45, "delta_pct": 18.0, "today": 8 },
    "kyc_pending": { "value": 6, "delta_pct": null, "today": 2 },
    "kyc_approved": { "value": 110, "delta_pct": 9.1, "today": 3 },
    "active_chamas": { "value": 24, "delta_pct": 4.3, "today": 1 },
    "active_goals": { "value": 58, "delta_pct": 11.5, "today": 4 },
    "successful_txs": { "value": 312, "delta_pct": 15.2, "today": 19 },
    "volume_kes": 485000,
    "volume_usdc": 3745.25
  }
}
```

### `GET /admin/charts/signups?period=7d|30d|all`
**Response (`200`):**
```json
{
  "labels": ["2026-12-01", "2026-12-02"],
  "series": {
    "total_signups": [5, 8],
    "kyc_approved": [2, 3]
  }
}
```

### `GET /admin/charts/transactions?period=7d|30d|all`
**Response (`200`):**
```json
{
  "labels": ["2026-12-01", "2026-12-02"],
  "series": {
    "count": [14, 19],
    "volume_usdc": [210.5, 340.0]
  }
}
```

---

## 4. Users

### `GET /admin/users?page=1&limit=25&kycStatus=all|approved|pending_review|pending|rejected|none&search=`
Selects **only non-sensitive** fields from `User` + counts of `chamas`, `createdGoals`, and transactions.

**Response (`200`):**
```json
{
  "total": 420,
  "users": [
    {
      "id": 12,
      "email": "user@example.com",
      "userName": "amina",
      "phoneE164": "254712345678",
      "smartAddress": "0x...",
      "location": "Nairobi",
      "kycTier": 2,
      "kycStatus": "approved",
      "kycVerifiedAt": "2026-12-05T10:00:00.000Z",
      "chama_count": 2,
      "goal_count": 1,
      "transaction_count": 14
    }
  ]
}
```

---

## 5. KYC Submissions & Approval

### `GET /admin/kyc?status=pending|processing|approved|rejected|all&page=1&limit=25`
Queries `KycSubmission` joined with `KycJob` and `User`.
**Do NOT return** `docNumberEnc`, `docNumberHash`, `frontKey`, `backKey`, `selfieKey`, or `kycDocumentNumber`.

**Response (`200`):**
```json
{
  "total": 3,
  "submissions": [
    {
      "id": 4,
      "jobId": "man_12_1733500000_ab12",
      "userId": 12,
      "provider": "manual",
      "status": "pending",
      "docType": "id_card",
      "country": "KEN",
      "firstName": "Amina",
      "lastName": "Kamau",
      "dateOfBirth": "1996-04-12",
      "phoneE164": "254712345678",
      "email": "amina@example.com",
      "userName": "amina",
      "smartAddress": "0x...",
      "location": "Nairobi",
      "flags": [],
      "rejectReason": null,
      "reviewedAt": null,
      "createdAt": "2026-12-06T12:00:00.000Z"
    }
  ]
}
```

### `POST /admin/kyc/:jobId/approve`
Approves a pending KYC submission inside a `prisma.$transaction`:
1. Update `KycJob` where `jobId`: set `status = "approved"`.
2. Update `KycSubmission` where `jobId`: set `reviewedAt = new Date()`, `rejectReason = null`.
3. Update `User` where `id = submission.userId`:
   - `kycStatus = "approved"`
   - `kycTier = 2`
   - `kycVerifiedAt = new Date()`
   - `kycDocumentType = submission.docType`
   - `kycFirstName = submission.firstName`
   - `kycLastName = submission.lastName`
   - `kycFullName = "${submission.firstName} ${submission.lastName}"`
   - `kycNationality = submission.country`

**Response (`200`):**
```json
{ "ok": true, "jobId": "man_12_1733500000_ab12", "status": "approved" }
```

### `POST /admin/kyc/:jobId/reject`
**Request:**
```json
{ "reason": "Name on ID does not match profile" }
```
Inside `prisma.$transaction`:
1. Update `KycJob` where `jobId`: set `status = "rejected"`.
2. Update `KycSubmission` where `jobId`: set `rejectReason = reason`, `reviewedAt = new Date()`.
3. Update `User` where `id = submission.userId`: set `kycStatus = "rejected"`.

**Response (`200`):**
```json
{ "ok": true, "jobId": "man_12_1733500000_ab12", "status": "rejected" }
```

---

## 6. Transactions

### `GET /admin/transactions?page=1&limit=25&source=all|pretium|chama_payment|chama_payout|goal_contribution|goal_withdrawal&status=all|completed|pending|failed&period=today|7d|30d|all`
Returns unified rows from `PretiumTransaction`, `Payment`, `PayOut`, `GoalContribution`, and `GoalWithdrawal`.

**Response (`200`):**
```json
{
  "total": 312,
  "transactions": [
    {
      "id": 91,
      "source": "pretium",
      "transactionCode": "MPESA123XYZ",
      "user_email": "amina@example.com",
      "user_name": "amina",
      "type": "onramp",
      "isOnramp": true,
      "status": "completed",
      "amount_kes": 1000,
      "amount_usdc": 7.72,
      "walletAddress": "0x...",
      "tx_hash": "0x...",
      "basescan_tx_url": "https://basescan.org/tx/0x...",
      "created_at": "2026-12-06T14:20:00.000Z"
    }
  ]
}
```

---

## 7. Marketing (Optional)

- `GET /admin/marketing/sources?period=today|7d|30d|all` → `{ period, sources: [{ utm_source, visits, signups, conversion_rate_pct }] }`
- `GET /admin/marketing/funnel?period=today|7d|30d|all` → `{ period, steps: [{ label, count, rate_pct }] }`
- `GET /admin/charts/marketing?period=7d|30d|all` → `{ labels, series: { visits: [], signups: [] }, by_source: {} }`

---

## 8. Waitlist (Handled Locally by `admin-dashboard`)

The `/waitlist` page queries `waitlist_submissions` directly from your Neon Postgres DB via `GET /api/waitlist` in `admin-dashboard` using `WAITLIST_DATABASE_URL` (no ChamaPay server route needed).

