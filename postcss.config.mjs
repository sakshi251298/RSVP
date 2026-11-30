/**
 * Tailwind v4 is a PostCSS plugin and nothing else — there is no
 * `tailwind.config.js` in this project and there should not be one. Content
 * detection is automatic (Tailwind walks the repo, minus `.gitignore`) and the
 * design tokens live in `src/app/globals.css` under `@theme`, because in v4 the
 * stylesheet *is* the config. Adding a JS config back would split the tokens
 * across two files, which is the one thing this ticket exists to prevent.
 */
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
