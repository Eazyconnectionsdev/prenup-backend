/**
 * Every kind of in-app notification a partner can receive.
 *
 * The handshake (mutual review) between the two partners:
 *   REVIEW_REQUESTED   my partner sent the information to me for review
 *   CHANGES_SUBMITTED  my partner made changes and sent them back to me
 *   CHANGES_REQUESTED  my partner pressed "Make Changes" on what I sent
 *   AGREEMENT_APPROVED my partner approved what I sent: the handshake is done
 */
export enum NotificationType {
  REVIEW_REQUESTED = 'REVIEW_REQUESTED',
  CHANGES_SUBMITTED = 'CHANGES_SUBMITTED',
  CHANGES_REQUESTED = 'CHANGES_REQUESTED',
  AGREEMENT_APPROVED = 'AGREEMENT_APPROVED',
}
