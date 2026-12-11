import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RequestContext } from './request-context';

/**
 * Like JwtAuthGuard, but lets signed-out requests through with no user
 * instead of refusing them. For endpoints that anyone may call but that should
 * know who is calling when they can (e.g. browser error reports, which also
 * come from the login page).
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(err: any, user: any) {
    if (err || !user) return null;
    RequestContext.setUser({
      id: String(user.id ?? user._id),
      role: user.role,
      email: user.email,
      name: user.name,
    });
    return user;
  }
}
