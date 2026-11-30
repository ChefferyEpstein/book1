// Copies the pinned engine from /mong-off into this function. Run after any engine change; tests fail if they drift.
import {copyFileSync} from 'node:fs';
for(const f of ['physics.mjs','rules.mjs','league.mjs'])copyFileSync(new URL('../../../mong-off/'+f,import.meta.url),new URL('./'+f,import.meta.url));
console.log('engine synced');
