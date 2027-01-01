// Pure content classification. No I/O: safe to unit-test and reuse anywhere.
//
// Category A (AUTO): routine educational content may auto-publish.
// Category B (APPROVAL): promotions, pricing, announcements and sensitive or
// uncertain claims ALWAYS require explicit owner approval, whatever the
// category says. Classification can only ever become stricter, never looser.

export const STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'SCHEDULED',
  'PUBLISHING',
  'PUBLISHED',
  'FAILED',
  'REJECTED',
  'CANCELLED',
];

export const DEFAULT_CATEGORY_MODES = {
  'ai-education': 'AUTO',
  'ai-tutorial': 'AUTO',
  'ai-tools': 'AUTO',
  'creator-education': 'AUTO',
  motivation: 'AUTO',
  marketing: 'APPROVAL',
  promotion: 'APPROVAL',
  announcement: 'APPROVAL',
};

// Each rule: [label, pattern]. Matched against title + topic + caption.
const APPROVAL_RULES = [
  ['pricing', /(?:₦|\$|£|€|\bNGN\b|\bUSD\b)\s?\d/i],
  ['pricing', /\b(price|pricing|cost|fee|fees|tuition|course fee|registration fee|pay(?:ment)?|checkout|bank transfer|account number)\b/i],
  ['discount or offer', /\b(discount|% off|offer|promo(?:tion)?|sale|deal|bonus|free trial|limited(?: time| offer| slots?)?|hurry|last chance|ends (?:today|soon|tomorrow))\b/i],
  ['call to buy or register', /\b(buy now|order now|register(?: now| today)?|sign up now|enroll(?: now)?|enrol(?: now)?|join now|book now|subscribe now|click the link|link in bio|dm (?:me|us) to (?:buy|register|join|order)|send (?:me|us) a (?:dm|message) to)\b/i],
  ['announcement', /\b(announcement|announcing|officially|breaking news|important notice|we are (?:launching|introducing)|now open|admissions? open|registration is open)\b/i],
  ['guaranteed or uncertain claim', /\b(guaranteed|guarantee|100%|risk[- ]free|proven results?|secret (?:cure|method|formula)|cure[sd]?|miracle|instant(?:ly)? (?:rich|results?)|make money fast|earn ₦|double your (?:money|income)|no risk)\b/i],
  ['health claim', /\b(cure|treatment|remedy|heals?|weight loss|detox)\b/i],
  ['political content', /\b(election|vote for|voting|campaign rally|politician|government policy)\b/i],
  ['sensitive topic', /\b(lawsuit|court case|arrested|scandal|allegation|accused of)\b/i],
];

/**
 * classifyContent({category, caption, topic, title}, categoryModes)
 * -> { classification: 'AUTO' | 'APPROVAL', reasons: string[] }
 */
export function classifyContent(input = {}, categoryModes = DEFAULT_CATEGORY_MODES) {
  const reasons = [];
  const category = String(input.category || '').trim();
  const mode = categoryModes?.[category];

  if (mode === 'APPROVAL') {
    reasons.push(`Category "${category}" requires approval`);
  } else if (!mode) {
    // Unknown categories are treated cautiously.
    reasons.push(`Unknown category "${category || '(none)'}" requires approval`);
  }

  const text = [input.title, input.topic, input.caption]
    .filter(Boolean)
    .join('\n');
  for (const [label, pattern] of APPROVAL_RULES) {
    if (pattern.test(text)) {
      const reason = `Contains ${label} language requiring approval`;
      if (!reasons.includes(reason)) reasons.push(reason);
    }
  }

  if (reasons.length > 0) return { classification: 'APPROVAL', reasons };
  return {
    classification: 'AUTO',
    reasons: [`Category "${category}" is routine educational content eligible for auto-publishing`],
  };
}

// Allowed status transitions per action.
const TRANSITIONS = {
  submit: ['DRAFT', 'REJECTED', 'FAILED'],
  approve: ['PENDING_APPROVAL'],
  reject: ['PENDING_APPROVAL'],
  cancel: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'FAILED'],
  schedule: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'FAILED', 'REJECTED'],
  'publish-now': ['DRAFT', 'APPROVED', 'SCHEDULED', 'FAILED'],
  edit: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'FAILED', 'REJECTED', 'CANCELLED'],
  delete: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'FAILED', 'REJECTED', 'CANCELLED', 'PUBLISHED'],
};

export function canTransition(status, action) {
  return (TRANSITIONS[action] || []).includes(status);
}
