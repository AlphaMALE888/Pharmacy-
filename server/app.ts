/**
 * Reusable Express application factory shared by:
 *  - Local / Node server entry point (server.ts)
 *  - Vercel serverless function entry point (api/index.ts)
 */

import express, { type Express } from 'express';
import { createApiRouter } from './httpRoutes.js';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const isProduction = process.env.NODE_ENV === 'production';

  // Baseline security headers for API responses (and HTML when served by Node)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    }
    next();
  });

  const defaultJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (
      req.method === 'POST' &&
      /^\/api\/admin\/pharmacies\/[^/]+\/medicines\/scan$/.test(req.path)
    ) {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });

  app.use('/api', createApiRouter());
  return app;
}
