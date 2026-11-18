// Content schemas describe the fields an editor renders, not website content or
// sample records. The frontend ships an identical copy at
// src/pages/dashboard/content-model.ts; keep the two in step.
export type FieldType = 'text' | 'textarea' | 'url' | 'date' | 'number' | 'image'

export type FieldDefinition = {
  key: string
  label: string
  type?: FieldType
  required?: boolean
  localized?: boolean
  hint?: string
  // Allowed values for a controlled vocabulary (rendered as a select).
  options?: string[]
  // Internal fields are editable in the workspace but stripped from the public
  // API responses (e.g. value bands that are for procurement teams only).
  internal?: boolean
}

export type Collection = {
  id: string
  name: string
  singular: string
  description: string
  group: string
  fields: FieldDefinition[]
}

const title: FieldDefinition = { key: 'title', label: 'Title', required: true, localized: true }
const description: FieldDefinition = { key: 'description', label: 'Description', type: 'textarea', localized: true }
const text = (key: string, label: string, localized = false): FieldDefinition => ({ key, label, type: 'textarea', localized })

export const collections: Collection[] = [
  {
    id: 'cases',
    name: 'Case Studies',
    singular: 'Case Study',
    description: 'Evidence of work and measurable change',
    group: 'Evidence',
    fields: [
      title,
      { key: 'client', label: 'Client', required: true },
      { key: 'sector', label: 'Sector' },
      { key: 'sectorAr', label: 'Sector (Arabic)' },
      { key: 'year', label: 'Year', type: 'number' },
      { key: 'tag', label: 'Audience tag' },
      { key: 'tagAr', label: 'Audience tag (Arabic)' },
      { ...text('mandate', 'Mandate', true), required: true },
      text('constraint', 'Constraint', true),
      { ...text('whatWeDid', 'What we did', true), required: true },
      text('whatChanged', 'What changed', true),
      text('measurement', 'How it was measured', true),
      { key: 'whoToAsk', label: 'Who to ask', hint: 'Only share contact details with explicit consent.' },
      { key: 'verification', label: 'Verification URL', type: 'url' },
    ],
  },
  {
    id: 'assignments',
    name: 'Assignments',
    singular: 'Assignment',
    description: 'Client engagements and procurement opportunities',
    group: 'Evidence',
    fields: [
      title,
      { key: 'client', label: 'Client', required: true },
      { key: 'valueBand', label: 'Value band', internal: true },
    ],
  },
  {
    id: 'publications',
    name: 'Publications',
    singular: 'Publication',
    description: 'Research, policy briefs and working papers',
    group: 'Knowledge',
    fields: [
      title,
      description,
      { key: 'author', label: 'Author' },
      { key: 'publicationDate', label: 'Publication date', type: 'date' },
      { key: 'contentType', label: 'Content type' },
      { key: 'contentTypeAr', label: 'Content type (Arabic)' },
      { key: 'language', label: 'Language', hint: 'AR, EN or AR/EN.' },
      { key: 'meta', label: 'Library meta', hint: 'e.g. Sep 2026 · 9 min' },
      { key: 'metaAr', label: 'Library meta (Arabic)' },
      { key: 'free', label: 'Free download', hint: 'true or false' },
      { key: 'domain', label: 'LDIA domain' },
      { key: 'sector', label: 'Sector' },
      { key: 'geography', label: 'Geography' },
      { key: 'reference', label: 'External reference', type: 'url' },
      text('citation', 'Citation'),
      text('bibtex', 'BibTeX'),
      { key: 'license', label: 'License' },
      { key: 'tags', label: 'Tags', hint: 'Separate tags with commas.' },
    ],
  },
  {
    id: 'instruments',
    name: 'Instruments',
    singular: 'Instrument',
    description: 'Frameworks, methods and practical tools',
    group: 'Knowledge',
    fields: [
      { ...title, label: 'Name' },
      description,
      { key: 'domain', label: 'LDIA domain' },
      { key: 'stage', label: 'G-stage' },
      text('whatItIs', 'What it is', true),
      text('whenToUse', 'When to use it', true),
      text('produces', 'What it produces', true),
      { key: 'license', label: 'License' },
      text('citation', 'Citation'),
      text('bibtex', 'BibTeX'),
      text('usedBy', 'Who has used it'),
    ],
  },
  {
    id: 'courses',
    name: 'Courses',
    singular: 'Course',
    description: 'Learning programmes and opportunities',
    group: 'Knowledge',
    fields: [
      title,
      description,
      { key: 'format', label: 'Format', hint: 'e.g. Three days, in person' },
      { key: 'formatAr', label: 'Format (Arabic)' },
      { key: 'price', label: 'Price', hint: 'e.g. EGP 18,000 per seat' },
      { key: 'priceAr', label: 'Price (Arabic)' },
      { key: 'seats', label: 'Seats left', type: 'number' },
      { key: 'level', label: 'Level' },
      { key: 'startDate', label: 'Start date', type: 'date' },
      { key: 'booking', label: 'Booking link', type: 'url' },
    ],
  },
  {
    id: 'experts',
    name: 'Experts',
    singular: 'Expert',
    description: 'Expert profiles and areas of expertise',
    group: 'Network',
    fields: [
      { ...title, label: 'Name' },
      { ...description, label: 'Biography' },
      { key: 'expertise', label: 'Expertise' },
      { key: 'geography', label: 'Geography' },
      { key: 'sector', label: 'Sector' },
      { key: 'country', label: 'Country' },
      { key: 'availability', label: 'Availability' },
    ],
  },
  {
    id: 'partners',
    name: 'Partners',
    singular: 'Partner',
    description: 'Organisations and delivery partnerships',
    group: 'Network',
    fields: [
      { ...title, label: 'Organisation' },
      description,
      { key: 'country', label: 'Country' },
      { key: 'sectors', label: 'Sectors' },
      { key: 'languages', label: 'Languages' },
      text('capabilities', 'Capability statement'),
      { key: 'photo', label: 'Photo', type: 'image', hint: 'Choose an image from the media library.' },
      { key: 'photoAlt', label: 'Photo alt text' },
    ],
  },
  {
    id: 'vacancies',
    name: 'Vacancies',
    singular: 'Vacancy',
    description: 'Open positions and opportunities',
    group: 'Network',
    fields: [
      title,
      description,
      { key: 'location', label: 'Location' },
      { key: 'salaryBand', label: 'Salary band' },
      { key: 'contractType', label: 'Contract type' },
      { key: 'deadline', label: 'Application deadline', type: 'date' },
    ],
  },
  {
    id: 'initiatives',
    name: 'Initiatives',
    singular: 'Initiative',
    description: 'Programmes and ongoing initiatives',
    group: 'Evidence',
    fields: [title, description, { key: 'status', label: 'Status' }, { key: 'meta', label: 'Meta' }],
  },
  {
    id: 'audiences',
    name: 'Audience Hubs',
    singular: 'Audience Hub',
    description: 'Reusable pages for seven audiences',
    group: 'Website',
    fields: [
      { ...title, label: 'Name' },
      { key: 'heading', label: 'Heading', localized: true },
      text('standfirst', 'Standfirst', true),
      text('questions', 'Questions', true),
      { key: 'short', label: 'Short description', localized: true },
      { key: 'kicker', label: 'Kicker', localized: true },
      { key: 'intro', label: 'Introduction', localized: true },
      { key: 'meta', label: 'Meta description', localized: true },
      { key: 'cta', label: 'Call to action', localized: true },
      { key: 'order', label: 'Order', type: 'number' },
      { key: 'contactPerson', label: 'Contact person' },
      { key: 'booking', label: 'Booking link', type: 'url' },
    ],
  },
  {
    id: 'team',
    name: 'Team & founders',
    singular: 'Person',
    description: 'Named founder, core team and associates shown on the About pages',
    group: 'About',
    fields: [
      { ...title, label: 'Name' },
      { key: 'role', label: 'Role', localized: true, required: true },
      text('focus', 'Focus', true),
      { key: 'photo', label: 'Photo', type: 'image', hint: 'Choose an image from the media library.' },
      { key: 'photoAlt', label: 'Photo alt text' },
      {
        key: 'group',
        label: 'Group',
        required: true,
        options: ['founder', 'team', 'associate'],
        hint: 'Founder and team appear on /about/team; associates appear on /about/associates.',
      },
      { key: 'order', label: 'Order', type: 'number' },
    ],
  },
  {
    id: 'testimonials',
    name: 'Testimonials',
    singular: 'Testimonial',
    description: 'Client feedback shown on the About section of the homepage',
    group: 'About',
    fields: [
      { ...title, label: 'Attribution', localized: true, required: true },
      { ...text('quote', 'Quote', true), required: true },
      { key: 'order', label: 'Order', type: 'number' },
    ],
  },
  {
    id: 'awards',
    name: 'Awards & certifications',
    singular: 'Award',
    description: 'Recognition shown on the About section of the homepage',
    group: 'About',
    fields: [
      title,
      { key: 'description', label: 'Description', type: 'textarea', localized: true },
      { key: 'year', label: 'Year' },
      { key: 'order', label: 'Order', type: 'number' },
    ],
  },
  {
    id: 'clients',
    name: 'Clients',
    singular: 'Client',
    description: 'Client types and references shown on the About pages',
    group: 'About',
    fields: [
      { ...title, label: 'Client' },
      { key: 'description', label: 'Description', type: 'textarea', localized: true },
      { key: 'order', label: 'Order', type: 'number' },
    ],
  },
]

export const collectionIds = collections.map((collection) => collection.id)

export type CollectionId = (typeof collections)[number]['id']

const byId = new Map(collections.map((collection) => [collection.id, collection]))

export function collectionById(id: string): Collection | undefined {
  return byId.get(id)
}

// Collection id -> Prisma ContentKind. The two are deliberately separate so the
// URL/editor vocabulary can change without rewriting stored rows.
export const kindByCollectionId: Record<string, string> = {
  assignments: 'ASSIGNMENT',
  cases: 'CASE',
  publications: 'PUBLICATION',
  instruments: 'INSTRUMENT',
  courses: 'COURSE',
  experts: 'EXPERT',
  partners: 'PARTNER',
  vacancies: 'VACANCY',
  initiatives: 'INITIATIVE',
  audiences: 'AUDIENCE',
  team: 'TEAM',
  testimonials: 'TESTIMONIAL',
  awards: 'AWARD',
  clients: 'CLIENT',
}

export const collectionIdByKind: Record<string, string> = Object.fromEntries(
  Object.entries(kindByCollectionId).map(([id, kind]) => [kind, id]),
)

export function kindForCollectionId(id: string): string | undefined {
  return kindByCollectionId[id]
}
