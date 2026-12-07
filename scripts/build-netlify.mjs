import {build} from 'vite';
import {build as bundle} from 'esbuild';
import {cp,readFile,mkdir,rm} from 'node:fs/promises';
await build();
// A literal, already-built entry is present both at ZIP root and in dist/.
await rm('assets',{recursive:true,force:true});
await cp('dist','.',{recursive:true});
// Validate that the native server function bundles separately from the browser.
await mkdir('.test-runtime/build',{recursive:true});
await bundle({entryPoints:['netlify/functions/api.ts'],outfile:'.test-runtime/build/api.mjs',bundle:true,platform:'node',format:'esm',packages:'external',define:{'process.env.NODE_ENV':'"production"'}});
const html=await readFile('dist/index.html','utf8');
if(!html.includes('/assets/')||html.includes('/main.tsx'))throw new Error('Frontend entry was not built.');
console.log('Netlify entry ready: dist/index.html; native API function bundle verified.');
