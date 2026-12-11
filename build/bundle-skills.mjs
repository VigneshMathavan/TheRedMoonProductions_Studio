// Copies the skills the app ships with into ./skills, so a copied app folder carries them to any studio PC.
// Motion Design comes first; the rest are technique libraries used by the format profiles.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'skills');
const userSkills = join(homedir(), '.claude', 'skills');

const sources = {
  'motion-design': 'D:/Projects/Production Studio/motion_design_skill/Motion Design/motion-design',
  'redmoon-puppet-production': 'D:/Projects/2D-Animation/.claude/skills/redmoon-puppet-production',
};
const fromUser = [
  'saas', 'product-launch-video', 'motion-graphics', 'oversized-cursor', 'seam-craft', 'motion-doctrine', 'cut-the-curve',
  'video-shotcraft', 'camera-arc', 'remotion-maps', 'faceless-explainer', 'vox-director', 'whiteboard', 'slideshow',
  'pr-to-video', 'anime-cel', 'paper-cutout', 'crayon-storybook', 'painted-animation', 'pixel-art', 'reels', 'shorts', 'youtube',
  'talking-head-recut', 'ghost-editor', 'embedded-captions', 'captions-overlay', 'music-to-video', 'blender-product-film',
  'threejs-animation', 'particle-system', 'shader-glsl', 'video-clone', 'style-sampling', 'sound', 'qa', 'theme', 'fx',
  'ffmpeg', 'ffmpeg-skill', 'general-video', 'media-use',
  'hyperframes', 'hyperframes-cli', 'hyperframes-registry', 'remotion-to-hyperframes', 'figma', 'reverse-any-video', 'director', 'edit',
];
for (const name of existsSync(userSkills) ? readdirSync(userSkills) : []) if ((name.startsWith('blender-') || name.startsWith('remotion-')) && !fromUser.includes(name)) fromUser.push(name);
for (const name of fromUser) sources[name] ??= join(userSkills, name);
// Outside skills that were reviewed and vendored (see vendor-skills/SOURCES.md).
const vendor = join(here, '..', 'vendor-skills');
for (const name of existsSync(vendor) ? readdirSync(vendor) : []) if (existsSync(join(vendor, name, 'SKILL.md'))) sources[name] ??= join(vendor, name);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const shipped = [], missing = [];
for (const [name, src] of Object.entries(sources)) {
  if (!existsSync(join(src, 'SKILL.md'))) { missing.push(name); continue; }
  cpSync(src, join(out, name), { recursive: true, dereference: true, filter: p => !/[\\/](node_modules|\.git|__pycache__)([\\/]|$)/.test(p) });
  shipped.push(name);
}
writeFileSync(join(out, 'skills.json'), JSON.stringify({ bundled: new Date().toISOString(), primary: 'motion-design', skills: shipped }, null, 2));
console.log(`skills: ${shipped.length} bundled` + (missing.length ? `, not found: ${missing.join(', ')}` : ''));
