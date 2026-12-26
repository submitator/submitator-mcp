// Compact views of what the API answers a personal session, by the rules of
// ../../projections.ts: keys are listed one by one, so a new field never
// reaches the model by accident, and unknown words pass through as strings.
import { compact, organicVisits, pick } from '../../projections.js';
import type { Account, Badge, Credits, Directory, Listing, Pace, Project, ProjectDetails } from './shapes.js';

// Counts by status: the words are the site's own and new ones may come, so
// only the values are checked.
export function countsView(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => typeof count === 'number'));
}

export function creditsView(credits: Credits | undefined) {
  return pick(credits, ['unlimited', 'total', 'used', 'held', 'free']);
}

export function paceView(pace: Pace | undefined) {
  return pick(pace, ['per_day', 'default_per_day']);
}

export function accountView(account: Account) {
  return compact({
    access: account.access,
    connected_app: account.connected_app,
    connected_at: account.connected_at,
    projects: account.projects,
    free_credits: account.free_credits,
    unlimited_projects: account.unlimited_projects,
    unused_plans: account.unused_plans,
  });
}

export function projectBasics(project: Project) {
  return { id: project.id, name: project.name, url: project.url };
}

export function projectRow(project: Project) {
  return compact({
    ...projectBasics(project),
    status: project.status,
    dr: project.domain_rating,
    credits: creditsView(project.credits),
    listings: countsView(project.listings),
  });
}

export function projectView(project: ProjectDetails) {
  return {
    ...projectRow(project),
    // Kept when empty: nothing waits for the person, which is an answer too.
    needs_from_you: project.needs_from_you.map((need) => pick(need, ['code', 'message', 'url'])),
    ...compact({
      pace: paceView(project.pace),
      auto_assign: project.auto_assign,
      badge: project.badge,
      tagline: project.tagline,
      category: project.category,
      pricing_model: project.pricing_model,
      marks: project.marks,
      results_url: project.results_url,
    }),
  };
}

export function directoryRow(directory: Directory) {
  return compact({
    id: directory.id,
    name: directory.name,
    url: directory.url,
    dr: directory.domain_rating,
    monthly_organic_visits: organicVisits(directory.monthly_organic_visits),
    topic: directory.topic,
    backlink: directory.backlink,
    backlink_condition: directory.backlink_condition,
    kind: directory.kind,
    outdated: directory.outdated,
    state: directory.state,
    locked_by: directory.locked_by,
    min_project_dr: directory.min_project_dr,
    waits_for_dr: directory.waits_for_dr,
  });
}

export function listingRow(listing: Listing) {
  return compact({
    directory: listing.directory,
    directory_id: listing.directory_id,
    dr: listing.domain_rating,
    status: listing.status,
    note: listing.note,
    backlink: listing.backlink,
    live_url: listing.live_url,
    result_url: listing.result_url,
    proof_url: listing.proof_url,
    submitted_at: listing.submitted_at,
    confirmed_at: listing.confirmed_at,
  });
}

export function badgeView(badge: Badge) {
  return compact({
    status: badge.status,
    note: badge.note,
    listings_rechecking: badge.listings_rechecking,
    listings_restarted: badge.listings_restarted,
    listings_waiting: badge.listings_waiting,
    install_prompt: badge.install_prompt,
    check_command: badge.check_command,
    url: badge.url,
  });
}
