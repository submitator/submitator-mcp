// What the API answers a personal session (PERSONAL_API_URL). A key without a
// value is left out, never null. Statuses, lock reasons and codes are open
// strings: new ones pass through to the model as they are.

export type Credits =
  | { unlimited?: undefined; total: number; used: number; held: number; free: number }
  // The All Directories plan.
  | { unlimited: true; used: number; held: number };

export interface Account {
  access: string;
  connected_app: string;
  connected_at: string;
  projects: number;
  free_credits: number;
  unlimited_projects?: number;
  unused_plans?: number;
}

export interface Project {
  id: string;
  name: string;
  url: string;
  status: string;
  domain_rating?: number;
  // Absent: no active plan on this project.
  credits?: Credits;
  listings: Record<string, number>;
}

// per_day is the person's own daily limit, default_per_day the plan's.
export interface Pace {
  per_day?: number;
  default_per_day?: number;
}

export interface ProjectDetails extends Project {
  needs_from_you: Array<{ code: string; message: string; url: string }>;
  pace?: Pace;
  auto_assign: boolean;
  badge: string;
  tagline?: string;
  category?: string;
  pricing_model?: string;
  marks?: string[];
  results_url: string;
}

export interface Directory {
  id: string;
  name: string;
  url: string;
  domain_rating?: number;
  monthly_organic_visits?: number;
  topic?: string;
  backlink?: string;
  backlink_condition?: string;
  kind?: string;
  outdated?: true;
  state: string;
  locked_by?: string[];
  min_project_dr?: number;
  waits_for_dr?: true;
}

// The whole list: suggested first, best first, then the rest by DR.
export interface ProjectDirectories {
  project: string;
  domain_rating?: number;
  credits?: Credits;
  // How many directories can be suggested at once.
  pick_limit: number;
  // One sentence per lock reason in the list.
  locks: Record<string, string>;
  directories: Directory[];
}

export interface Submitted {
  added: number;
  // Of the ids in this call.
  already_listed: number;
  started: number;
  // Of the whole project, so it can be more than this call added.
  waiting: number;
  waiting_for_dr: number;
  limit_reached: boolean;
  paused: boolean;
  pace?: Pace;
  credits?: Credits;
}

export interface Listing {
  directory: string;
  directory_id: string;
  domain_rating?: number;
  status: string;
  note?: string;
  backlink?: string;
  live_url?: string;
  result_url?: string;
  proof_url?: string;
  submitted_at?: string;
  confirmed_at?: string;
}

export interface ProjectListings {
  project: string;
  counts: Record<string, number>;
  listings: Listing[];
}

export interface Badge {
  status: string;
  note?: string;
  // After a check, of the listings that had stopped for a badge: being checked
  // again now, sent out again by this call, and still stopped.
  listings_rechecking?: number;
  listings_restarted?: number;
  listings_waiting?: number;
  install_prompt?: string;
  check_command?: string;
  url?: string;
}
