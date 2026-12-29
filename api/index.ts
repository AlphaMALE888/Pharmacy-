/**
 * Vercel Serverless Function entry point for /api/* routes.
 * Static Vite build files in dist/ are served directly by Vercel's CDN.
 */

import 'dotenv/config';
import { createApp } from '../server/app';
import { assertProductionSessionSecretIfRequired } from '../server/sessionCookies';

assertProductionSessionSecretIfRequired();

const app = createApp();

export default app;
