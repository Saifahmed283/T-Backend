import { z } from 'zod'

/**
 * A URL that may also be cleared. `z.string().url()` already accepts http(s);
 * the explicit message is what the dashboard surfaces under the field.
 */
const urlField = (label: string) =>
  z.string().url(`${label} must be a valid URL, for example https://example.com`).optional().or(z.literal(''))

/** A destination can be an internal route (/about/team) or a full http(s) URL. */
const linkField = (label: string) =>
  z
    .string()
    .refine(
      (value) =>
        value === '' || value.startsWith('/') || /^https?:\/\//i.test(value),
      `${label} must be an internal path starting with / or a full http(s) URL`,
    )

export const socialLinksSchema = z.object({
  linkedin: urlField('LinkedIn URL'),
  twitter: urlField('X URL'),
  youtube: urlField('YouTube URL'),
  instagram: urlField('Instagram URL'),
})

export const contactSchema = z.object({
  email: z
    .string()
    .email('Enter a valid email address')
    .optional()
    .or(z.literal('')),
  phone: z.string().optional().or(z.literal('')),
  address: z.string().optional().or(z.literal('')),
})

export const legalSchema = z.object({
  companyName: z.string().optional().or(z.literal('')),
  registrationNumber: z.string().optional().or(z.literal('')),
  vatNumber: z.string().optional().or(z.literal('')),
  privacyPolicyUrl: urlField('Privacy policy URL'),
  termsOfServiceUrl: urlField('Terms of service URL'),
})

export const seoSchema = z.object({
  defaultTitle: z.string().optional().or(z.literal('')),
  defaultDescription: z.string().optional().or(z.literal('')),
  defaultImage: urlField('Default social image URL'),
  twitterHandle: z.string().optional().or(z.literal('')),
})

export const heroSchema = z.object({
  headline: z.string().optional().or(z.literal('')),
  subheadline: z.string().optional().or(z.literal('')),
  ctaText: z.string().optional().or(z.literal('')),
  ctaUrl: z.string().optional().or(z.literal('')),
  backgroundImage: urlField('Hero background image URL'),
})

export const announcementSchema = z.object({
  enabled: z.boolean(),
  message: z.string().optional().or(z.literal('')),
  messageAr: z.string().optional().or(z.literal('')),
  linkText: z.string().optional().or(z.literal('')),
  linkUrl: urlField('Announcement link URL'),
  type: z.enum(['info', 'warning', 'success'], 'Choose info, warning, or success').optional(),
})

export const whoWeAreSchema = z.object({
  philosophyUrl: linkField('Philosophy link'),
  partnershipsUrl: linkField('Partnerships link'),
  peopleUrl: linkField('People link'),
  clientsUrl: linkField('Clients link'),
})

export const siteSettingsSchema = z.object({
  contact: contactSchema.optional(),
  legal: legalSchema.optional(),
  social: socialLinksSchema.optional(),
  seo: seoSchema.optional(),
  hero: heroSchema.optional(),
  announcement: announcementSchema.optional(),
  whoWeAre: whoWeAreSchema.optional(),
  navigation: z.array(z.object({
    label: z.string(),
    url: z.string(),
    order: z.number(),
  })).optional(),
}).strict()

export type SiteSettings = z.infer<typeof siteSettingsSchema>

export const siteSettingsDefaults: SiteSettings = {
  contact: { email: '', phone: '', address: '' },
  legal: { companyName: '', registrationNumber: '', vatNumber: '', privacyPolicyUrl: '', termsOfServiceUrl: '' },
  social: { linkedin: '', twitter: '', youtube: '', instagram: '' },
  seo: { defaultTitle: '', defaultDescription: '', defaultImage: '', twitterHandle: '' },
  hero: { headline: '', subheadline: '', ctaText: '', ctaUrl: '', backgroundImage: '' },
  announcement: { enabled: false, message: '', messageAr: '', linkText: '', linkUrl: '', type: 'info' },
  whoWeAre: { philosophyUrl: '', partnershipsUrl: '', peopleUrl: '', clientsUrl: '' },
  navigation: [],
}

export function mergeWithDefaults(data: Partial<SiteSettings>): SiteSettings {
  return siteSettingsSchema.parse({
    ...siteSettingsDefaults,
    ...data,
    contact: { ...siteSettingsDefaults.contact, ...data.contact },
    legal: { ...siteSettingsDefaults.legal, ...data.legal },
    social: { ...siteSettingsDefaults.social, ...data.social },
    seo: { ...siteSettingsDefaults.seo, ...data.seo },
    hero: { ...siteSettingsDefaults.hero, ...data.hero },
    announcement: { ...siteSettingsDefaults.announcement, ...data.announcement },
    whoWeAre: { ...siteSettingsDefaults.whoWeAre, ...data.whoWeAre },
  })
}