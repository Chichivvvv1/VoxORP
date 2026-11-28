# Security Specification — VoxLink PTT

## Phase 0: Data Invariants & Threat Model

1. **Identity & Authentication**
   - All authenticated actions require `request.auth != null` and `request.auth.token.email_verified == true`.
   - Document IDs (`channelId`, `userId`) are strictly validated; path traversal or invalid slugs are rejected.
   - Users' private emails live only in `/users/{userId}` (readable strictly by the owner or global admin), never in `/profiles/{userId}` or `/channels/{channelId}`.

2. **Hidden / Undiscoverable Salons (`/channels/{channelId}`)**
   - `allow list: if false;` is enforced unconditionally on `/channels`. No client can list, browse, or query salons.
   - `allow get` is granted to verified signed-in users who provide the exact `channelId` slug, allowing manual addition by exact name.
   - Each user's personal salon list is stored privately in `/users/{userId}/savedChannels/{channelId}`, accessible only to `request.auth.uid == userId`.

3. **Creator & Admin Authority (`/channels/{channelId}/members/{memberId}`)**
   - Creating a salon requires `request.resource.data.creatorId == request.auth.uid` and immutable `creatorId`, `id`, `name`, `topicKey`, `createdAt`.
   - Self-joining `/channels/{channelId}/members/{uid}` by non-creators is strictly restricted to `role == 'member'`.
   - Only the salon creator (`channels/{channelId}.data.creatorId == request.auth.uid`) can promote or demote another member's `role` between `'admin'` and `'member'`.
   - Admins can update channel metadata (`frequency`, `description`) and remove `'member'` entries, but cannot promote new admins, demote the creator, or delete the salon.

## Dirty Dozen Attack Vectors (Must Be Denied)
1. Unauthenticated read/write to any path (`profiles`, `users`, `channels`, `members`, `savedChannels`).
2. Enumerating/listing `/channels` to discover hidden salons.
3. Unverified email user writing to `profiles`, `users`, or `channels`.
4. User elevating their global role to `'admin'` in `/users/{uid}`.
5. Joining `/channels/{id}/members/{uid}` with `role == 'admin'` or `'creator'`.
6. Channel admin attempting to promote another member to `'admin'` or `'creator'` (creator-only privilege).
7. Channel member attempting to modify their own `role` via `update`.
8. Non-creator attempting to delete a channel or change `creatorId`.
9. Reading another user's `/users/{otherUid}` (email PII) or `/users/{otherUid}/savedChannels`.
10. Backdating/spoofing `createdAt` or `updatedAt` (must equal `request.time`).
11. Injecting extra undeclared fields (`hasOnly` enforced on all writes).
12. Exceeding max string bounds (`displayName > 32`, `name > 40`, `description > 80`).
