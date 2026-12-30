// Reads public GitHub data for config.username and saves it to data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const at = (p) => new URL(p, import.meta.url);
const { username } = JSON.parse(await readFile(at('config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set: skipping the fetch. Cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-cards' },
    body: JSON.stringify({ query, variables: { login: username, ...variables } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${await res.text()}`);
  const { data, errors } = await res.json();
  // Fail loudly, so a bad day at the API never replaces real cards with wrong numbers.
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  if (!data.user) throw new Error(`No GitHub user called ${username}`);
  return data.user;
}

const user = await gql(`query($login: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    contributionsCollection {
      contributionCalendar { weeks { contributionDays { date contributionCount contributionLevel } } }
    }
  }
}`);

const repos = [];
for (let after = null; ;) {
  const { repositories: page } = await gql(`query($login: String!, $after: String) {
    user(login: $login) {
      repositories(first: 100, after: $after, privacy: PUBLIC, ownerAffiliations: OWNER, isFork: false) {
        pageInfo { hasNextPage endCursor }
        nodes { name stargazerCount languages(first: 100) { edges { size node { name } } } }
      }
    }
  }`, { after });
  repos.push(...page.nodes);
  if (!page.pageInfo.hasNextPage) break;
  after = page.pageInfo.endCursor;
}

// The API counts commits for at most one year at a time, so add the years up.
const firstYear = new Date(user.createdAt).getUTCFullYear();
const years = Array.from({ length: new Date().getUTCFullYear() - firstYear + 1 }, (_, i) => firstYear + i);
const perYear = await gql(`query($login: String!) { user(login: $login) { ${years.map((y) =>
  `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`).join('\n')} } }`);

const sizes = {};
for (const repo of repos) {
  if (repo.name.toLowerCase() === username.toLowerCase()) continue; // don't count these cards as code
  for (const { size, node } of repo.languages.edges) sizes[node.name] = (sizes[node.name] ?? 0) + size;
}

const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];
const data = {
  followers: user.followers.totalCount,
  stats: {
    commits: Object.values(perYear).reduce((sum, y) => sum + y.totalCommitContributions, 0),
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: repos.length,
  },
  languages: Object.entries(sizes).map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
  calendar: user.contributionsCollection.contributionCalendar.weeks.flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS.indexOf(d.contributionLevel) })),
};

await mkdir(at('data/'), { recursive: true });
await writeFile(at('data/github.json'), JSON.stringify(data, null, 2) + '\n');
console.log('Saved data/github.json', data.stats);
