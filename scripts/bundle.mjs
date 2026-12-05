// Builds dist/PORTING-GUIDE.md: the guide followed by every source file as an appendix,
// so a developer or coding agent can read one file.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['client/widget.html', 'html'], ['client/feedback.css', 'css'], ['client/feedback.js', 'js'], ['client/guides.js', 'js'], ['client/recorder.js', 'js'],
  ['server/feedback-core.js', 'js'], ['server/feedback-server.js', 'js'],
  ['migrations/sqlite.sql', 'sql'], ['migrations/postgres.sql', 'sql'], ['migrations/upgrade-2.1.sql', 'sql'], ['migrations/upgrade-2.2.sql', 'sql'],
  ['examples/sqlite-adapter.js', 'js'], ['examples/postgres-adapter.js', 'js'],
  ['routine/feedback-cli.sh', 'bash'], ['routine/review-prompt.md', 'markdown'],
];
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
let out = readFileSync(join(root, 'docs/GUIDE.md'), 'utf8').trimEnd() + '\n\n---\n\n# Appendices: reference source\n\n';
files.forEach(([path], i) => { out += `- Appendix ${letters[i]}: \`${path}\`\n`; });
files.forEach(([path, lang], i) => {
  const src = readFileSync(join(root, path), 'utf8').trimEnd();
  const fence = src.includes('```') ? '````' : '```';
  out += `\n---\n\n## Appendix ${letters[i]}: \`${path}\`\n\n${fence}${lang}\n${src}\n${fence}\n`;
});
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/PORTING-GUIDE.md'), out);
console.log(`dist/PORTING-GUIDE.md: ${out.split('\n').length} lines`);
