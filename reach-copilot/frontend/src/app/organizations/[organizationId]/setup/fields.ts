/** Names match the backend's. `one` and `many` are used in labels. */
export const SINGLE_FACTS = [
  { name: "company_name", label: "Company name" },
  { name: "product_name", label: "Product name" },
  { name: "category", label: "Category" },
  { name: "value_proposition", label: "Value proposition" },
  { name: "description", label: "Description" },
] as const;

export const FACT_LISTS = [
  { name: "core_features", one: "core feature", many: "Core features" },
  { name: "target_audience", one: "audience", many: "Target audience" },
  { name: "customer_problems", one: "customer problem", many: "Customer problems" },
  { name: "use_cases", one: "use case", many: "Use cases" },
  { name: "differentiators", one: "differentiator", many: "What makes you different" },
  { name: "public_pricing", one: "price", many: "Public pricing" },
] as const;

export const DISCOVERY_LISTS = [
  { name: "competitors", path: "/competitors", one: "competitor", many: "Competitors" },
  { name: "keywords", path: "/keywords", one: "keyword", many: "Keywords" },
  { name: "search_queries", path: "/search-queries", one: "search", many: "Buyer searches" },
  { name: "subreddits", path: "/subreddits", one: "subreddit", many: "Subreddits" },
] as const;

export type SingleName = (typeof SINGLE_FACTS)[number]["name"];
export type FactListName = (typeof FACT_LISTS)[number]["name"];
export type DiscoveryName = (typeof DISCOVERY_LISTS)[number]["name"];
export type ListName = FactListName | DiscoveryName;
export type FieldName = SingleName | ListName;
