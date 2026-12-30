# Scout Firestore Security Specification

## Data Invariants
1. **Strict Multi-User Isolation:** Every document under `/users/{userId}` (including `/private`, `/applications`, and `/savedJobs`) MUST have `ownerId == request.auth.uid == userId`. No user can read, list, create, modify, or delete another user's records.
2. **Verified Email Required:** Every write operation requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps:** `ownerId` and `createdAt` can never change on update. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
4. **No Self-Assigned Privileges:** Users may only create `/users/{userId}` with `role == 'user'`. `/admins/{adminId}` is strictly read-only to the matching user and never writable via client SDKs.
5. **Bounded Sizes & Closed Key Sets:** Every string and array is bounded by exact `maxLength`/size limits matching `firebase-blueprint.json`. Unknown "ghost" fields are rejected on create (`hasOnly`) and update (`affectedKeys().hasOnly`).
6. **Fail-Closed Verification Status:** `SavedJobRecord` only accepts `verificationStatus` in `['verified', 'ai_screened', 'unverified_flagged']`. Client updates cannot fabricate `verificationStatus == 'verified'`.
7. **PII Isolation:** `email`, `cvText`, and personal preferences live strictly inside `/users/{userId}/private/{docId}`, accessible only to `userId` (or an admin document holder).

## Dirty Dozen Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated read** of `/users/alice/applications/app_1`.
2. **Cross-user read/list** by `bob` on `/users/alice/applications` or `/users/alice/private/profile`.
3. **Unverified email write** (`email_verified: false`) creating `/users/alice/applications/app_1`.
4. **Identity spoofing**: `bob` creating `/users/bob/applications/app_1` with `ownerId: "alice"`.
5. **Self-assigned admin role**: `bob` creating `/users/bob` with `role: "admin"`.
6. **Direct admin write**: `bob` creating `/admins/bob` with `{ grantedAt: serverTimestamp() }`.
7. **Shadow ghost field**: `alice` creating `/users/alice/applications/app_1` with extra key `isVerified: true`.
8. **Invalid ID poisoning**: `alice` creating `/users/alice/applications/bad$id/../../../x`.
9. **Oversized CV / Denial of Wallet**: `alice` writing `cvText` of length `35000` (> `30000`).
10. **Forged client timestamp**: `alice` creating `/users/alice/applications/app_1` with `createdAt: "2020-01-01T00:00:00Z"`.
11. **Terminal ownership mutation**: `alice` updating `ownerId` or `createdAt` on an existing application record.
12. **Forged verification promotion**: `alice` updating `savedJobs/job_1` to set `verificationStatus: "verified"`.
