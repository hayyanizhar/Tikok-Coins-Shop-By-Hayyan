import express from 'express';
import serverless from 'serverless-http';
import { createApp } from '../../server/app.ts';

const wrapper = express();

// Normalize Netlify Function rewrite paths so /api/* Express routes always match.
wrapper.use((req, _res, next) => {
  const prefix = '/.netlify/functions/api';
  if (req.url === prefix || req.url.startsWith(`${prefix}/`) || req.url.startsWith(`${prefix}?`)) {
    req.url = `/api${req.url.slice(prefix.length)}`;
  }
  next();
});

wrapper.use(createApp());

export const handler = serverless(wrapper, {
  binary: ['image/*'],
});
