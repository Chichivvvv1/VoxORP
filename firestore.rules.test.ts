/**
 * Phase 0 & Dirty Dozen Security Rules Verification Spec (VoxLink PTT)
 * Run against Firebase Emulator Suite (@firebase/rules-unit-testing) when testing locally.
 */
export const SECURITY_RULES_TEST_CASES = [
  {
    name: 'Denies unauthenticated read/write on channels, users, and profiles',
    expectAllow: false,
    collection: 'channels/salon-secret',
  },
  {
    name: 'Denies listing /channels so hidden salons remain invisible unless added by exact name',
    expectAllow: false,
    operation: 'list',
    collection: 'channels',
  },
  {
    name: 'Allows verified user to get /channels/{channelId} when exact normalized name is provided',
    expectAllow: true,
    operation: 'get',
    collection: 'channels/salon-secret',
  },
  {
    name: 'Denies self-joining /channels/{id}/members/{uid} with role admin or creator',
    expectAllow: false,
    operation: 'create',
    collection: 'channels/salon-secret/members/user_b',
    payload: { role: 'admin' },
  },
  {
    name: 'Allows non-creator to self-join /channels/{id}/members/{uid} strictly with role member',
    expectAllow: true,
    operation: 'create',
    collection: 'channels/salon-secret/members/user_b',
    payload: { role: 'member' },
  },
  {
    name: 'Allows only the creator to promote/demote a member between admin and member',
    expectAllow: true,
    operation: 'update',
    actor: 'creator',
    collection: 'channels/salon-secret/members/user_b',
    payload: { role: 'admin' },
  },
  {
    name: 'Denies a channel admin (non-creator) from promoting another member to admin',
    expectAllow: false,
    operation: 'update',
    actor: 'admin',
    collection: 'channels/salon-secret/members/user_c',
    payload: { role: 'admin' },
  },
  {
    name: 'Denies member from updating their own role or deleting another admin',
    expectAllow: false,
    operation: 'update',
    actor: 'member',
    collection: 'channels/salon-secret/members/user_b',
    payload: { role: 'admin' },
  },
  {
    name: 'Denies reading another user private account email or savedChannels list',
    expectAllow: false,
    operation: 'get',
    actor: 'user_a',
    collection: 'users/user_b/savedChannels/salon-secret',
  },
];
