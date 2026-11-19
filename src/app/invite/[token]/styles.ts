/**
 * The page's stylesheet, inlined.
 *
 * Mobile-first and deliberately plain: most guests open this from an email or a
 * messaging app on a phone, often on a slow connection, and a legible page that
 * arrives in one request beats a prettier one that needs a framework. No
 * component library, no external stylesheet, no web font.
 *
 * The base rules are the phone layout — a single column, full-width controls,
 * 16px inputs so iOS does not zoom on focus, and tap targets no smaller than
 * 44px. The one media query widens the column on anything larger.
 */
export const pageStyles = `
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    background: #f6f5f3;
    color: #1b1b1b;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    line-height: 1.5;
  }
  .wrap { max-width: 34rem; margin: 0 auto; padding: 1rem 1rem 4rem; }
  .card {
    background: #fff;
    border: 1px solid #e3e0da;
    border-radius: 12px;
    padding: 1.25rem;
    margin-bottom: 1rem;
  }
  h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 0.75rem; }
  h2 { font-size: 1.1rem; margin: 0 0 0.75rem; }
  .meta { margin: 0 0 0.5rem; }
  .meta-label {
    display: block;
    font-size: 0.8rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #6b665e;
  }
  .description { white-space: pre-wrap; margin: 1rem 0 0; }
  .note {
    background: #fdf6e3;
    border: 1px solid #e8d9a8;
    border-radius: 10px;
    padding: 0.9rem 1rem;
  }
  .note.closed { background: #fdecec; border-color: #f0c2c2; }
  fieldset { border: 0; margin: 0 0 1.25rem; padding: 0; }
  legend { font-weight: 600; padding: 0; margin-bottom: 0.5rem; }
  label { display: block; font-weight: 600; margin-bottom: 0.35rem; }
  .hint { display: block; font-weight: 400; color: #5c574f; font-size: 0.9rem; }
  input[type="text"], input[type="number"], textarea {
    width: 100%;
    min-height:44px;
    padding: 0.6rem 0.7rem;
    font: inherit;
    font-size: 16px;
    border: 1px solid #c9c4ba;
    border-radius: 8px;
    background: #fff;
  }
  textarea { min-height: 6rem; }
  .choices { display: grid; gap: 0.5rem; }
  .choice {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height:44px;
    padding: 0.5rem 0.75rem;
    border: 1px solid #c9c4ba;
    border-radius: 8px;
    font-weight: 600;
    cursor: pointer;
  }
  .choice input { width: 1.15rem; height: 1.15rem; margin: 0; }
  .choice.selected { border-color: #1b1b1b; background: #f1efea; }
  .names { display: grid; gap: 0.5rem; }
  button[type="submit"] {
    width: 100%;
    min-height:44px;
    padding: 0.8rem 1rem;
    font: inherit;
    font-weight: 600;
    color: #fff;
    background: #1b1b1b;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
  }
  button[disabled] { opacity: 0.55; cursor: default; }
  .error {
    margin: 0 0 1rem;
    padding: 0.75rem 0.9rem;
    border-radius: 8px;
    background: #fdecec;
    border: 1px solid #f0c2c2;
  }
  .saved {
    margin: 0 0 1rem;
    padding: 0.75rem 0.9rem;
    border-radius: 8px;
    background: #eaf6ec;
    border: 1px solid #b9ddc1;
  }
  @media (min-width: 40rem) {
    .wrap { padding: 2.5rem 1.5rem 5rem; }
    .card { padding: 1.75rem; }
    h1 { font-size: 2rem; }
    .choices { grid-template-columns: repeat(3, 1fr); }
  }
`;
