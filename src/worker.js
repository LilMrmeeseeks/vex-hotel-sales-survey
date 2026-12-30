import { onRequestGet, onRequestOptions, onRequestPost } from '../functions/api/submit.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/submit') {
      const context = { request, env, ctx };
      if (request.method === 'OPTIONS') return onRequestOptions(context);
      if (request.method === 'GET') return onRequestGet(context);
      if (request.method === 'POST') return onRequestPost(context);
      return new Response(JSON.stringify({ ok: false, message: 'Method Not Allowed' }), {
        status: 405,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }
    return env.ASSETS.fetch(request);
  }
};
