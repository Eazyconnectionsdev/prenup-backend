// jwt-auth.guard.ts
import { ExecutionContext, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import { RequestContext } from './request-context';
import { SecurityEventService } from '../tracking/security-event.service';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(@Optional() private readonly securityEvents?: SecurityEventService) {
    super();
  }

  handleRequest(err, user, info, context: ExecutionContext) {
    if (err) {
      throw err;
    }
    if (!user) {
      if (info?.name === 'TokenExpiredError') this.recordExpiredSession(context);
      throw new UnauthorizedException();
    }
    // Audit records made during this request name this user as the actor.
    RequestContext.setUser({
      id: String(user.id ?? user._id),
      role: user.role,
      email: user.email,
      name: user.name,
    });
    return user;
  }

  // Security & Access: a request on a session that has run out. The token's
  // signature is checked before it names anyone.
  private recordExpiredSession(context: ExecutionContext) {
    if (!this.securityEvents || !process.env.JWT_SECRET) return;
    try {
      const req = context.switchToHttp().getRequest();
      const header: string | undefined = req?.headers?.authorization;
      const token =
        req?.cookies?.access_token || (header?.startsWith('Bearer ') ? header.slice(7) : null);
      if (!token) return;
      const payload: any = new JwtService({ secret: process.env.JWT_SECRET }).verify(token, {
        ignoreExpiration: true,
      });
      if (!payload?.id) return;
      const path = (req.originalUrl || req.url || '').split('?')[0];
      void this.securityEvents
        .sessionExpired({ id: payload.id, role: payload.role }, `${payload.id}|${payload.iat}`, path)
        .catch(() => undefined);
    } catch {
      // Unsigned or malformed: nothing to record against.
    }
  }
}
