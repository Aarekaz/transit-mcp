// Mirror the Worker's Text module rule when Vite transforms the server.
export const skillMarkdown = {
  name: 'transit-skill-markdown',
  /** @param {string} source @param {string} id */
  transform(source, id) {
    if (id.endsWith('/SKILL.md')) return { code: 'export default ' + JSON.stringify(source), map: null };
  },
};
