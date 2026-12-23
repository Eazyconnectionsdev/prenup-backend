import { NotificationType } from './enum/notification-type.enum';

/** Site paths a notification links to. */
const FINAL_REVIEW = '/dashboard/final-review-confirmation';
const DASHBOARD = '/dashboard';

type Template = (actor: string) => {
  title: string;
  message: string;
  link: string;
};

/**
 * The wording of every notification, in one place. `actor` is the partner
 * who did the thing (first name, or "Your partner").
 */
export const NOTIFICATION_TEMPLATES: Record<NotificationType, Template> = {
  [NotificationType.REVIEW_REQUESTED]: (actor) => ({
    title: 'Review requested',
    message: `${actor} has sent the information to you for review. Please review it and approve it if you agree, or request changes.`,
    link: FINAL_REVIEW,
  }),

  [NotificationType.CHANGES_SUBMITTED]: (actor) => ({
    title: 'Changes submitted for your review',
    message: `${actor} has submitted changes to the information for your review. You can review the updated information and either agree to the changes or request further changes.`,
    link: FINAL_REVIEW,
  }),

  [NotificationType.CHANGES_REQUESTED]: (actor) => ({
    title: 'Changes requested',
    message: `${actor} has not approved the information and is making changes. You will be notified when the updated information is sent back to you for review.`,
    link: DASHBOARD,
  }),

  [NotificationType.AGREEMENT_APPROVED]: (actor) => ({
    title: 'Agreement approved',
    message: `${actor} has approved the information. Your agreement is now confirmed by both of you and has been passed to your case manager.`,
    link: DASHBOARD,
  }),
};
