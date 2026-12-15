import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { specialistVersion, validateSkills } from './specialists.mjs';

export async function loadSkillLibrary(directory) {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (manifest?.version !== specialistVersion) throw new Error('Unsupported skill library version. Use a version 2 manifest.');
  if (!Array.isArray(manifest.skills) || !Array.isArray(manifest.order) ||
      manifest.skills.length < 1 || manifest.skills.length > 16 ||
      manifest.order.length !== manifest.skills.length || manifest.skills.some((skill, index) =>
        typeof skill?.name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name) || skill.id !== manifest.order[index]) ||
      new Set(manifest.skills.map(skill => skill.name)).size !== manifest.skills.length) {
    throw new Error('Invalid skill library manifest');
  }
  const skills = await Promise.all(manifest.skills.map(async ({ name, id, description, template, fields, metadataSha256 }) => {
    const content = await readFile(join(directory, name, 'SKILL.md'), 'utf8');
    const markdown = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(content);
    if (!markdown?.[2].trim()) throw new Error(`Missing skill instructions: ${name}`);
    const metadata = JSON.stringify({ id, description, template, fields, name });
    if (createHash('sha256').update(`${markdown[1]}\n${metadata}`).digest('hex') !== metadataSha256) {
      throw new Error(`Skill metadata differs from manifest: ${name}`);
    }
    return { id, description, template, fields, instructions: markdown[2].trim() };
  }));
  validateSkills(skills);
  return skills;
}
