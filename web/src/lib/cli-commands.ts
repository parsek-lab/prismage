/** Install commands served by this instance, so the origin is never hard-coded. */
export const cliInstallCommand = (origin: string) =>
  `npm install -g ${origin}/cli/prismage-cli.tgz`;

export const skillInstallCommand = (origin: string) =>
  `mkdir -p ~/.claude/skills/prismage-cli && curl -fsSL ${origin}/cli/prismage-cli-SKILL.md -o ~/.claude/skills/prismage-cli/SKILL.md`;
