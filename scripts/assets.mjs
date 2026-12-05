// Copy the client files next to the app's own static files, for hosts that serve one folder
// (Cloudflare Workers static assets). Run by wrangler's build step.
import { copyFileSync } from 'node:fs';
const root = new URL('..', import.meta.url);
for (const f of ['feedback.js', 'guides.js', 'recorder.js', 'feedback.css']) copyFileSync(new URL(`client/${f}`, root), new URL(`app/public/${f}`, root));
