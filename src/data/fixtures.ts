import type { TrailingSlashMode } from '@openaccess-guard/core';

export interface VirtualFile {
  path: string;
  html: string;
}

export interface VirtualResource {
  path: string;
  content: string;
  sizeBytes?: number;
  contentHash?: string;
}

export interface FixturePreset {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  baselineLabel: string;
  candidateLabel: string;
  trailingSlash: TrailingSlashMode;
  basePath: string;
  baselineTimestamp: string;
  candidateTimestamp: string;
  baselineFiles: VirtualFile[];
  candidateFiles: VirtualFile[];
  baselineResources?: VirtualResource[];
  candidateResources?: VirtualResource[];
  initialRetirements?: Array<{
    route: string;
    reason: string;
    approvedBy: string;
    approvedAt: string;
  }>;
}

export const FIXTURE_PRESETS: FixturePreset[] = [
  {
    id: 'courseware-v2',
    label: 'Open Courseware & Docs: V1 → V2 Release',
    shortLabel: 'Courseware V1 → V2',
    description:
      'Simulates a documentation restructure: one moved course page (with fuzzy match), one renamed heading anchor, one removed PDF download, one new missing alt attribute, one preexisting legacy alt issue ignored, and one archived event.',
    baselineLabel: '.openaccess-guard/manifest.json (V1)',
    candidateLabel: './dist (PR #248)',
    trailingSlash: 'preserve',
    basePath: '/',
    baselineTimestamp: '2026-01-15T09:00:00.000Z',
    candidateTimestamp: '2026-12-20T09:30:00.000Z',
    baselineFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open Courseware Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/courses/python/basics/">Python</a> <a href="/python/install/">Install</a></nav></header>
    <main>
      <h1 id="portal-home">Open Courseware</h1>
      <p>Free, public tutorials and software documentation maintained by volunteers.</p>
      <img src="/images/campus-legacy.svg" />
      <img src="/images/divider.svg" alt="" />
    </main>
    <footer>Published under CC BY-SA 4.0</footer>
  </body>
</html>`,
      },
      {
        path: 'courses/python/basics/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Python Basics — Open Courseware</title></head>
  <body>
    <header><nav><a href="/">Home</a></nav></header>
    <main>
      <h1 id="intro">Introduction to Python Basics</h1>
      <p>Learn Python variables, loops, functions, dictionaries, and virtual environments step by step in this practical guide for students and teachers.</p>
      <section id="variables"><h2>Variables and Types</h2><p>Assign numbers, strings, lists, and booleans cleanly.</p></section>
      <section id="exercises"><h2>Practice Exercises</h2><p>Build a temperature converter and a simple CLI notebook.</p></section>
      <a href="/files/python-cheatsheet.pdf">Download Python Cheatsheet (PDF)</a>
    </main>
    <footer>Open Courseware</footer>
  </body>
</html>`,
      },
      {
        path: 'python/install/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Installing Python — Docs</title></head>
  <body>
    <header><nav><a href="/">Home</a></nav></header>
    <main>
      <h1 id="install-overview">Installing Python</h1>
      <section id="windows"><h2>Windows Setup</h2><p>Use the official installer and verify your PATH settings.</p></section>
      <section id="macos"><h2>macOS Setup</h2><p>Install via Homebrew or the universal binary package.</p></section>
      <img src="/images/terminal-demo.svg" alt="Terminal showing Python version output" />
      <a href="/files/setup-checklist.pdf">Setup checklist (PDF)</a>
    </main>
    <footer>Open Courseware</footer>
  </body>
</html>`,
      },
      {
        path: 'events/2024-summit/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>2024 Educator Summit</title></head>
  <body>
    <main>
      <h1 id="summit">2024 Educator Summit</h1>
      <p>Archive of workshop schedules and lightning talks from the 2024 gathering.</p>
    </main>
  </body>
</html>`,
      },
    ],
    candidateFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open Courseware Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/learn/python/basics/">Python</a> <a href="/python/install/">Install</a></nav></header>
    <main>
      <h1 id="portal-home">Open Courseware</h1>
      <p>Free, public tutorials and software documentation maintained by volunteers.</p>
      <img src="/images/campus-legacy.svg" />
      <img src="/images/divider.svg" alt="" />
    </main>
    <footer>Published under CC BY-SA 4.0 · 2026</footer>
  </body>
</html>`,
      },
      {
        path: 'learn/python/basics/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Python Basics — Open Courseware</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/learn/python/basics/">Learn</a></nav></header>
    <main>
      <h1 id="intro">Introduction to Python Basics</h1>
      <p>Learn Python variables, loops, functions, dictionaries, and virtual environments step by step in this practical guide for students and teachers.</p>
      <section id="variables"><h2>Variables and Types</h2><p>Assign numbers, strings, lists, and booleans cleanly.</p></section>
      <section id="exercises"><h2>Practice Exercises</h2><p>Build a temperature converter and a simple CLI notebook.</p></section>
      <a href="/files/python-cheatsheet.pdf">Download Python Cheatsheet (PDF)</a>
    </main>
    <footer>Open Courseware 2026</footer>
  </body>
</html>`,
      },
      {
        path: 'python/install/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Installing Python — Docs</title></head>
  <body>
    <header><nav><a href="/">Home</a></nav></header>
    <main>
      <h1 id="install-overview">Installing Python</h1>
      <section id="windows-setup"><h2>Windows Setup</h2><p>Use the official installer and verify your PATH settings.</p></section>
      <section id="macos"><h2>macOS Setup</h2><p>Install via Homebrew or the universal binary package.</p></section>
      <img src="/images/terminal-demo.svg" />
    </main>
    <footer>Open Courseware 2026</footer>
  </body>
</html>`,
      },
    ],
  },
  {
    id: 'alpha-broken',
    label: 'Alpha Fixture: before → broken (exit 1)',
    shortLabel: 'Alpha: broken',
    description:
      'Matches examples/before vs. examples/broken: removes fees.html, renames #admissions to #admissions-updated, drops legacy anchor, and removes alt from guide.svg while leaving preexisting legacy-banner.svg debt untouched.',
    baselineLabel: 'examples/before',
    candidateLabel: 'examples/broken',
    trailingSlash: 'preserve',
    basePath: '/',
    baselineTimestamp: '2026-01-10T00:00:00.000Z',
    candidateTimestamp: '2026-12-20T09:00:00.000Z',
    baselineFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open University Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/fees.html">Fees</a></nav></header>
    <main>
      <h1 id="welcome">Student Resources</h1>
      <p>Download campus guidance and check semester deadlines.</p>
      <section id="admissions">
        <h2>Admissions Guide</h2>
        <img src="guide.svg" alt="Campus orientation map" />
        <img src="legacy-banner.svg" />
      </section>
      <a name="legacy-anchor">Legacy section</a>
    </main>
    <footer>OpenAccess Guard Example</footer>
  </body>
</html>`,
      },
      {
        path: 'fees.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Tuition and Fees</title></head>
  <body>
    <main>
      <h1 id="fee-schedule">Tuition and Fees</h1>
      <section id="deadlines"><h2>Payment Deadlines</h2><p>Fall tuition is due before classes start.</p></section>
      <a href="/files/fee-schedule-2026.pdf">Download fee schedule (PDF)</a>
    </main>
  </body>
</html>`,
      },
    ],
    candidateFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open University Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a></nav></header>
    <main>
      <h1 id="welcome">Student Resources</h1>
      <p>Download campus guidance and check semester deadlines.</p>
      <section id="admissions-updated">
        <h2>Admissions Guide</h2>
        <img src="guide.svg" />
        <img src="legacy-banner.svg" />
      </section>
    </main>
    <footer>OpenAccess Guard Example</footer>
  </body>
</html>`,
      },
    ],
  },
  {
    id: 'alpha-repair',
    label: 'Alpha Fixture: before → repair (exit 0)',
    shortLabel: 'Alpha: repair',
    description:
      'Matches examples/before vs. examples/repair: restores fees.html, #admissions, #legacy-anchor, and alt text on guide.svg. Adds decorative alt="" image without triggering a false positive.',
    baselineLabel: 'examples/before',
    candidateLabel: 'examples/repair',
    trailingSlash: 'preserve',
    basePath: '/',
    baselineTimestamp: '2026-01-10T00:00:00.000Z',
    candidateTimestamp: '2026-12-20T09:15:00.000Z',
    baselineFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open University Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/fees.html">Fees</a></nav></header>
    <main>
      <h1 id="welcome">Student Resources</h1>
      <p>Download campus guidance and check semester deadlines.</p>
      <section id="admissions">
        <h2>Admissions Guide</h2>
        <img src="guide.svg" alt="Campus orientation map" />
        <img src="legacy-banner.svg" />
      </section>
      <a name="legacy-anchor">Legacy section</a>
    </main>
    <footer>OpenAccess Guard Example</footer>
  </body>
</html>`,
      },
      {
        path: 'fees.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Tuition and Fees</title></head>
  <body>
    <main>
      <h1 id="fee-schedule">Tuition and Fees</h1>
      <section id="deadlines"><h2>Payment Deadlines</h2><p>Fall tuition is due before classes start.</p></section>
      <a href="/files/fee-schedule-2026.pdf">Download fee schedule (PDF)</a>
    </main>
  </body>
</html>`,
      },
    ],
    candidateFiles: [
      {
        path: 'index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Open University Portal</title></head>
  <body>
    <header><nav><a href="/">Home</a> <a href="/fees.html">Fees</a></nav></header>
    <main>
      <h1 id="welcome">Student Resources</h1>
      <p>Download campus guidance and check semester deadlines.</p>
      <section id="admissions">
        <h2>Admissions Guide</h2>
        <img src="guide.svg" alt="Campus orientation map" />
        <img src="legacy-banner.svg" />
        <img src="decorative-rule.svg" alt="" />
      </section>
      <a name="legacy-anchor">Legacy section</a>
    </main>
    <footer>OpenAccess Guard Example</footer>
  </body>
</html>`,
      },
      {
        path: 'fees.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>Tuition and Fees</title></head>
  <body>
    <main>
      <h1 id="fee-schedule">Tuition and Fees</h1>
      <section id="deadlines"><h2>Payment Deadlines</h2><p>Fall tuition is due before classes start.</p></section>
      <a href="/files/fee-schedule-2026.pdf">Download fee schedule (PDF)</a>
    </main>
  </body>
</html>`,
      },
    ],
  },
  {
    id: 'parser-edge-cases',
    label: 'Parser Safety: <template>, <script> & Duplicate IDs',
    shortLabel: 'Parser Edge Cases',
    description:
      'Verifies that fake anchors/images inside <script>, <style>, <noscript>, <template>, and comments produce zero false positives, while a real duplicate id="overview" is flagged accurately.',
    baselineLabel: 'baseline/safe.html',
    candidateLabel: 'candidate/edge-cases.html',
    trailingSlash: 'ignore',
    basePath: '/',
    baselineTimestamp: '2026-06-01T00:00:00.000Z',
    candidateTimestamp: '2026-12-20T09:45:00.000Z',
    baselineFiles: [
      {
        path: 'docs/reference/index.html',
        html: `<!doctype html>
<html lang="en">
  <head><title>API Reference</title></head>
  <body>
    <main>
      <h1 id="overview">API Reference</h1>
      <h2 id="CaseSensitive">Configuration</h2>
    </main>
  </body>
</html>`,
      },
    ],
    candidateFiles: [
      {
        path: 'docs/reference.html',
        html: `<!doctype html>
<html lang="en">
  <head>
    <title>API Reference</title>
    <style>.demo::before { content: '<img src="style-ghost.png">'; }</style>
  </head>
  <body>
    <!-- <div id="comment-ghost"></div><img src="comment-ghost.png"> -->
    <main>
      <h1 id="overview">API Reference</h1>
      <p id="overview">Duplicate ID introduced accidentally.</p>
      <h2 id="CaseSensitive">Configuration</h2>
      <script>const html = '<div id="script-ghost"><img src="script-ghost.png"></div>';</script>
      <template><section id="template-ghost"><img src="template-ghost.png"></section></template>
      <noscript><img src="noscript-ghost.png"></noscript>
    </main>
  </body>
</html>`,
      },
    ],
  },
];
