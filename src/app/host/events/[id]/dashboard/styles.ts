/**
 * The dashboard's stylesheet, inlined — same reasoning as the invitation page:
 * no component library, no external stylesheet, no web font, one request.
 *
 * Mobile first. A host checks this from a phone while standing in a shop
 * deciding how much to buy, so the base rules are the narrow layout: the two
 * headcounts first and largest, each household a card rather than a table row,
 * controls at least 44px. The media query turns the household cards into a
 * table-like grid only when there is room for one.
 */
export const dashboardStyles = `
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    background: #f6f5f3;
    color: #1b1b1b;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    line-height: 1.5;
  }
  .wrap { max-width: 56rem; margin: 0 auto; padding: 1rem 1rem 4rem; }
  h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 0.25rem; }
  h2 { font-size: 1.05rem; margin: 1.75rem 0 0.75rem; }
  .sub { margin: 0 0 1.25rem; color: #5c574f; }
  .card {
    background: #fff;
    border: 1px solid #e3e0da;
    border-radius: 12px;
    padding: 1rem 1.1rem;
    margin-bottom: 0.75rem;
  }
  .headline { display: grid; gap: 0.75rem; grid-template-columns: 1fr 1fr; }
  .stat {
    background: #fff;
    border: 1px solid #e3e0da;
    border-radius: 12px;
    padding: 0.9rem 1rem;
  }
  .stat-label {
    display: block;
    font-size: 0.78rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #6b665e;
  }
  .stat-value { display: block; font-size: 2rem; font-weight: 700; line-height: 1.1; }
  .stat-unit { display: block; font-size: 0.85rem; color: #5c574f; }
  .stat.primary { border-color: #1b1b1b; }
  .counts { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0 0; padding: 0; list-style: none; }
  .counts li {
    border: 1px solid #e3e0da;
    background: #fff;
    border-radius: 999px;
    padding: 0.35rem 0.8rem;
    font-size: 0.9rem;
  }
  .counts .n { font-weight: 700; }
  .rate { margin: 0.75rem 0 0; color: #5c574f; }
  form.controls { display: grid; gap: 0.5rem; margin: 0 0 1rem; }
  input[type="search"], select {
    width: 100%;
    min-height: 44px;
    padding: 0.55rem 0.7rem;
    font: inherit;
    font-size: 16px;
    border: 1px solid #c9c4ba;
    border-radius: 8px;
    background: #fff;
  }
  .controls button, .export {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0.6rem 1rem;
    font: inherit;
    font-weight: 600;
    border-radius: 8px;
    border: 1px solid #1b1b1b;
    background: #1b1b1b;
    color: #fff;
    text-decoration: none;
    cursor: pointer;
  }
  .export { background: #fff; color: #1b1b1b; }
  .household { display: grid; gap: 0.35rem; }
  .household-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
    justify-content: space-between;
  }
  .household-name { font-weight: 700; font-size: 1.05rem; }
  .pill {
    border-radius: 999px;
    padding: 0.15rem 0.7rem;
    font-size: 0.82rem;
    font-weight: 700;
    border: 1px solid #c9c4ba;
  }
  .pill.YES { background: #eaf6ec; border-color: #b9ddc1; }
  .pill.NO { background: #fdecec; border-color: #f0c2c2; }
  .pill.MAYBE { background: #fdf6e3; border-color: #e8d9a8; }
  .pill.PENDING { background: #f1efea; }
  .field { margin: 0; }
  .field-label {
    font-size: 0.78rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #6b665e;
    margin-right: 0.4rem;
  }
  .message { white-space: pre-wrap; }
  .link-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.4rem; }
  code.link {
    font-size: 0.85rem;
    background: #f1efea;
    border-radius: 6px;
    padding: 0.2rem 0.45rem;
    word-break: break-all;
  }
  .copy {
    min-height: 44px;
    padding: 0.4rem 0.9rem;
    font: inherit;
    font-weight: 600;
    border: 1px solid #c9c4ba;
    border-radius: 8px;
    background: #fff;
    cursor: pointer;
  }
  .empty { color: #5c574f; }
  .note {
    background: #fdf6e3;
    border: 1px solid #e8d9a8;
    border-radius: 10px;
    padding: 0.9rem 1rem;
  }
  @media (min-width: 46rem) {
    .wrap { padding: 2.5rem 1.5rem 5rem; }
    h1 { font-size: 2rem; }
    .headline { grid-template-columns: repeat(4, 1fr); }
    form.controls { grid-template-columns: 1fr 12rem auto auto; align-items: center; }
  }
`;
