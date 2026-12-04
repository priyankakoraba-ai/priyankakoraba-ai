import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const username = "priyankakoraba-ai";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(root, "assets");
const token = process.env.GITHUB_TOKEN;
const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "profile-graphics-generator",
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

async function fetchJSON(url) {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}): ${url}`);
  }
  return response.json();
}

async function fetchContributionCalendar() {
  const url = `https://github.com/users/${username}/contributions`;
  const response = await fetch(url, {
    headers: { "User-Agent": "profile-graphics-generator" },
  });
  if (!response.ok) {
    throw new Error(`Contribution calendar request failed (${response.status})`);
  }

  const html = await response.text();
  const heading = html.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? "";
  const total = heading
    .replace(/<[^>]*>/g, " ")
    .match(/[\d,]+/)?.[0]
    ?.replaceAll(",", "");
  const days = new Map();

  for (const match of html.matchAll(/<td\b([^>]*)>/gi)) {
    const date = match[1].match(/\bdata-date="(\d{4}-\d{2}-\d{2})"/)?.[1];
    const level = match[1].match(/\bdata-level="([0-4])"/)?.[1];
    if (date && level !== undefined) days.set(date, Number(level));
  }

  if (!total || days.size < 300) {
    throw new Error("Could not parse GitHub contribution calendar");
  }
  return { total: Number(total), days };
}

async function fetchRepositories() {
  const repositories = [];
  for (let page = 1; page <= 10; page += 1) {
    const pageItems = await fetchJSON(
      `https://api.github.com/users/${username}/repos?type=owner&visibility=public&per_page=100&page=${page}`,
    );
    repositories.push(...pageItems);
    if (pageItems.length < 100) return repositories;
  }
  throw new Error("Too many public repositories to paginate safely");
}

function escapeXML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
}

function renderStats(profile, repositories, contributionTotal) {
  const stars = repositories
    .filter((repo) => !repo.fork)
    .reduce((sum, repo) => sum + repo.stargazers_count, 0);
  const metrics = [
    ["Contributions (1 year)", contributionTotal],
    ["Public repositories", profile.public_repos],
    ["Stars earned", stars],
    ["Followers", profile.followers],
  ];
  const cards = metrics.map(([label, value], index) => {
    const x = 20 + index * 205;
    return `<g>
      <rect x="${x}" y="48" width="185" height="112" rx="10" fill="#ffffff" stroke="#d0d7de"/>
      <text x="${x + 16}" y="82" fill="#57606a" font-size="14">${escapeXML(label)}</text>
      <text x="${x + 16}" y="126" fill="#1f2328" font-size="30" font-weight="700">${Number(value).toLocaleString("en-US")}</text>
    </g>`;
  }).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="180" viewBox="0 0 840 180" role="img" aria-labelledby="title description">
  <title id="title">GitHub profile statistics for ${username}</title>
  <desc id="description">Public repositories, stars, followers, and contributions in the past year.</desc>
  <rect width="840" height="180" rx="12" fill="#f6f8fa"/>
  <text x="20" y="30" fill="#1f2328" font-size="16" font-weight="600">GitHub profile statistics</text>
  ${cards}
</svg>`;
}

async function renderLanguages(repositories) {
  const totals = new Map();
  const eligible = repositories.filter((repo) => !repo.fork && !repo.archived);
  for (const repo of eligible) {
    const languages = await fetchJSON(
      `https://api.github.com/repos/${username}/${encodeURIComponent(repo.name)}/languages`,
    );
    for (const [language, bytes] of Object.entries(languages)) {
      totals.set(language, (totals.get(language) ?? 0) + bytes);
    }
  }

  const sorted = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 7);
  const totalBytes = sorted.reduce((sum, [, bytes]) => sum + bytes, 0);
  const colors = ["#3572A5", "#f1e05a", "#e34c26", "#563d7c", "#b07219", "#89e051", "#178600"];
  const rows = sorted.map(([language, bytes], index) => {
    const y = 58 + index * 28;
    const percentage = totalBytes ? (bytes / totalBytes) * 100 : 0;
    return `<g>
      <text x="24" y="${y + 13}" fill="#1f2328" font-size="13">${escapeXML(language)}</text>
      <rect x="150" y="${y}" width="500" height="16" rx="8" fill="#eaeef2"/>
      <rect x="150" y="${y}" width="${Math.max(percentage * 5, 2)}" height="16" rx="8" fill="${colors[index % colors.length]}"/>
      <text x="675" y="${y + 13}" fill="#57606a" font-size="13">${percentage.toFixed(1)}%</text>
    </g>`;
  }).join("");

  const height = Math.max(100, 58 + sorted.length * 28);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 ${height}" role="img" aria-labelledby="title">
  <title id="title">Most-used programming languages in public repositories</title>
  <rect width="720" height="${height}" rx="12" fill="#ffffff" stroke="#d0d7de"/>
  <text x="24" y="30" fill="#1f2328" font-size="16" font-weight="600">Languages across public repositories</text>
  ${rows || '<text x="24" y="68" fill="#57606a" font-size="13">No language data available yet.</text>'}
</svg>`;
}

function renderContributionHistory({ total, days }) {
  const dates = [...days.keys()].sort();
  const firstDate = new Date(`${dates[0]}T00:00:00Z`);
  firstDate.setUTCDate(firstDate.getUTCDate() - firstDate.getUTCDay());
  const weeks = new Set();
  const cells = [];
  const palette = ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"];
  const monthLabels = new Map();

  for (const dateText of dates) {
    const level = days.get(dateText);
    const date = new Date(`${dateText}T00:00:00Z`);
    const dayIndex = Math.round((date - firstDate) / 86_400_000);
    const week = Math.floor(dayIndex / 7);
    const day = dayIndex % 7;
    weeks.add(week);
    if (date.getUTCDate() === 1) monthLabels.set(week, date.toLocaleString("en-US", { month: "short", timeZone: "UTC" }));
    cells.push(`<rect x="${52 + week * 13}" y="${42 + day * 13}" width="10" height="10" rx="2" fill="${palette[level]}"><title>${dateText}: level ${level}</title></rect>`);
  }

  const labels = [...monthLabels].map(([week, month]) =>
    `<text x="${52 + week * 13}" y="30" fill="#57606a" font-size="11">${month}</text>`,
  ).join("");
  const dayLabels = ["Mon", "Wed", "Fri"].map((label, index) =>
    `<text x="10" y="${62 + index * 26}" fill="#57606a" font-size="10">${label}</text>`,
  ).join("");
  const width = Math.max(780, 64 + (Math.max(...weeks) + 1) * 13);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="154" viewBox="0 0 ${width} 154" role="img" aria-labelledby="title description">
  <title id="title">GitHub contribution history</title>
  <desc id="description">${total.toLocaleString("en-US")} contributions in the past year.</desc>
  <rect width="${width}" height="154" rx="12" fill="#ffffff" stroke="#d0d7de"/>
  <text x="16" y="21" fill="#1f2328" font-size="13" font-weight="600">${total.toLocaleString("en-US")} contributions in the past year</text>
  ${labels}
  ${dayLabels}
  ${cells.join("")}
  <text x="16" y="145" fill="#57606a" font-size="10">Less</text>
  ${palette.map((color, index) => `<rect x="${48 + index * 14}" y="137" width="10" height="10" rx="2" fill="${color}"/>`).join("")}
  <text x="124" y="145" fill="#57606a" font-size="10">More</text>
</svg>`;
}

const [profile, repositories, calendar] = await Promise.all([
  fetchJSON(`https://api.github.com/users/${username}`),
  fetchRepositories(),
  fetchContributionCalendar(),
]);
const languageGraphic = await renderLanguages(repositories);

await mkdir(outputDir, { recursive: true });
await Promise.all([
  writeFile(path.join(outputDir, "profile-stats.svg"), renderStats(profile, repositories, calendar.total)),
  writeFile(path.join(outputDir, "language-stats.svg"), languageGraphic),
  writeFile(path.join(outputDir, "contribution-history.svg"), renderContributionHistory(calendar)),
]);
