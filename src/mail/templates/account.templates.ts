// src/mail/templates/account.templates.ts
// Account emails: password reset, password changed, lawyer welcome.
// Brand: Let's Prenup

import { buildLetsPrenupEmailHtml } from './email-builder';
import { BRAND, BRAND_HTML, esc } from './template-utils';

export function buildPasswordResetEmail(p: { resetUrl: string; expiryHours?: number }) {
  const hours = p.expiryHours;
  const validity = hours
    ? `This link is valid for ${hours} hour${hours === 1 ? '' : 's'} and can only be used once.`
    : 'This link is valid for a limited time and can only be used once.';
  const subject = `Reset Your ${BRAND} Password`;
  const text = `We received a request to reset your password.\nClick the link to proceed: ${p.resetUrl}\n\n${validity}\n\nIf you did not request this, please ignore this email.`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Password Reset',
    heading: 'Reset Your Password',
    icon: '🔑',
    body: `We received a request to reset the password for your ${BRAND_HTML} account.<br/><br/>Click the button below to choose a new password.<br/><br/>${validity}`,
    ctaLabel: 'Reset Password',
    ctaUrl: p.resetUrl,
    footerNote: 'If you did not request a password reset, you can safely ignore this email and your password will stay the same.',
  });
  return { subject, text, html };
}

export function buildPasswordChangedEmail(p: { email: string }) {
  const subject = `Your ${BRAND} Password Was Changed`;
  const text = `Your ${BRAND} password was just changed.\n\nIf this wasn't you, please reset your password immediately and contact support.`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Security Alert',
    heading: 'Your Password Was Changed',
    icon: '🔒',
    body: `The password for your ${BRAND_HTML} account (<strong>${esc(p.email)}</strong>) was just changed.<br/><br/>You can now sign in with your new password.`,
    footerNote: `If you did not make this change, please reset your password immediately and contact support.`,
  });
  return { subject, text, html };
}

/**
 * Welcome email for a lawyer account an admin created. It carries a sign-in
 * link and a one-time link to choose a password; it never contains a password.
 */
export function buildLawyerWelcomeEmail(p: {
  to: string;
  name: string;
  companyName?: string;
  loginUrl: string;
  setPasswordUrl: string;
  expiryHours: number;
}) {
  const validity = `The password link is valid for ${p.expiryHours} hour${p.expiryHours === 1 ? '' : 's'} and can only be used once.`;
  const firm = p.companyName ? ` for ${p.companyName}` : '';
  const subject = `Welcome to ${BRAND}: Your Lawyer Account Is Ready`;
  const text = `Hello ${p.name},\n\nA ${BRAND} lawyer account has been created for you${firm}.\n\nSign in with this email address (${p.to}): ${p.loginUrl}\n\nChoose your own password here: ${p.setPasswordUrl}\n\n${validity}\n\nIf you were not expecting this, you can ignore this email.`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Welcome',
    heading: 'Your Lawyer Account Is Ready',
    icon: '⚖️',
    body: `Hello ${esc(p.name)},<br/><br/>A ${BRAND_HTML} lawyer account has been created for you${p.companyName ? ` for <strong>${esc(p.companyName)}</strong>` : ''}.<br/><br/>Sign in with this email address (<strong>${esc(p.to)}</strong>) at <a href="${esc(p.loginUrl)}">${esc(p.loginUrl)}</a>.<br/><br/>Use the button below to choose your own password. ${validity}`,
    ctaLabel: 'Set Your Password',
    ctaUrl: p.setPasswordUrl,
    footerNote: 'If you were not expecting this email, you can safely ignore it.',
  });
  return { subject, text, html };
}
