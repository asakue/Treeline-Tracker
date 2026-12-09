/**
 * @fileoverview Shared Route Context & Express Handler Utilities
 * Centralizes auth guard instantiation, async error forwarding, and response formatting
 * across all API route families.
 */

import { Request, Response, NextFunction, RequestHandler } from 'express';
import { IRepositories } from '../../repositories/interfaces.js';
import { TokenService } from '../../auth/jwt.js';
import { createAuthGuard, AuthenticatedRequest } from '../../middleware/auth.guard.js';

export type AuthGuard = ReturnType<typeof createAuthGuard>;

export interface RouteContext {
  readonly repos: IRepositories;
  readonly tokenService: TokenService;
  readonly authGuard: AuthGuard;
}

export function createRouteContext(repos: IRepositories, tokenService: TokenService): RouteContext {
  return {
    repos,
    tokenService,
    authGuard: createAuthGuard(tokenService),
  };
}

type AsyncRouteHandler<TReq extends Request = AuthenticatedRequest> = (
  req: TReq,
  res: Response,
  next: NextFunction
) => Promise<unknown> | unknown;

export function asyncHandler<TReq extends Request = AuthenticatedRequest>(
  handler: AsyncRouteHandler<TReq>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req as TReq, res, next)).catch(next);
  };
}

export function sendOk<T>(res: Response, data: T, statusCode = 200): Response {
  return res.status(statusCode).json({
    success: true,
    data,
  });
}
