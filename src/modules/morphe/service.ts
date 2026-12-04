/**
 * Morphe service - orchestrates classifier, flow engine, sessions, and lead
 * persistence. Persisted leads use the existing Submission table so they are
 * automatically covered by the Data Subject Request pipeline (access/delete/export).
 */
import { config } from "../../config/config.js";
import { prisma } from "../../db/prisma.js";
import { createSubmission } from "../submissions/submissions.service.js";
import { createClassifier } from "./classifier.js";
import { findKnowledgeAnswer } from "./knowledge-base.js";
import { FlowEngine } from "./flow.js";
import { morpheSessions } from "./session.js";
import type { FlowSlot } from "./flow.js";

type ChatAttachment = { name: string; type?: string; size?: number; text?: string };

const classifier = createClassifier();

// Cache the public workspace ID at module init; it never changes within a process.
// In test mode the database is reset between tests, so we must not cache.
let publicWorkspaceId: string | null = null

async function getPublicWorkspaceId(): Promise<string> {
  if (publicWorkspaceId && !config.isTest) return publicWorkspaceId
  const ws = await prisma.workspace.findUnique({ where: { slug: config.PUBLIC_WORKSPACE_SLUG }, select: { id: true } })
  if (!ws) throw new Error(`Public workspace "${config.PUBLIC_WORKSPACE_SLUG}" not found`)
  if (!config.isTest) publicWorkspaceId = ws.id
  return ws.id
}

// Flow configuration - mirrors morphe/flow/flow.yaml but with bilingual copy
// and real TerraMorph routes. Edit copy here; no retraining needed for wording changes.
export const FLOW_CONFIG = {
  startState: "greeting",
  states: {
    greeting: {
      say: [
        "Welcome to **TerraMorph**. I'm **Morphe**, your intake companion.\n\nMy role is to turn what you're carrying into a **clear, fundable next step** — guided by our **LDIA delivery architecture**.\n\n**How can I help you today?**\n1. **New idea or initiative** — I'll guide you through LDIA to shape it into a fundable case\n2. **Partnership with TerraMorph** — explore funder, government, or consultancy routes\n3. **General question** — ask about our methodology, services, or team\n4. **Just browsing** — no pressure, take your time\n\nWhat brings you here?",
      ],
      sayAr: [
        "أهلاً بك في **تيرامورف**. أنا **مورفي**، رفيق الاستقبال لديك.\n\nمهمتي أن أحوّل ما تحمله إلى **خطوة تالية واضحة وقابلة للتمويل** — موجّهة بهندسة **LDIA للتسليم**.\n\n**كيف يمكنني مساعدتك اليوم؟**\n1. **فكرة أو مبادرة جديدة** — أرشدك عبر LDIA لصياغة حالة قابلة للتمويل\n2. **شراكة مع تيرامورف** — استكشف مسارات الممولين، الحكومات، أو الاستشاريين\n3. **سؤال عام** — اسأل عن منهجيتنا، خدماتنا، أو فريقنا\n4. **مجرد تصفح** — لا ضغط، خذ وقتك\n\nما الذي يجلبك إلينا؟",
      ],
      expectsSlot: "visitor_type",
      intents: ["new_idea", "partner_inquiry", "general_question", "just_browsing"],
      routes: {
        new_idea: "sector",
        partner_inquiry: "partner_type",
        general_question: "general_qa",
        just_browsing: "soft_close",
        fallback: "clarify_intent",
      },
      suggestLinks: ["method", "about"],
    },
    clarify_intent: {
      say: [
        "Of course. To direct you precisely, please choose one:\n\n1. **New idea or initiative** — I'll guide you through LDIA to shape it into a fundable case\n2. **Partnership with TerraMorph** — explore funder, government, or consultancy routes\n3. **General question** — ask about our methodology, services, or team\n4. **Just browsing** — no pressure, take your time",
      ],
      sayAr: [
        "بالتأكيد. لتوجيهك بدقة، يرجى اختيار أحد الخيارات:\n\n1. **فكرة أو مبادرة جديدة** — أرشدك عبر LDIA لصياغة حالة قابلة للتمويل\n2. **شراكة مع تيرامورف** — استكشف مسارات الممولين، الحكومات، أو الاستشاريين\n3. **سؤال عام** — اسأل عن منهجيتنا، خدماتنا، أو فريقنا\n4. **مجرد تصفح** — لا ضغط، خذ وقتك",
      ],
      expectsSlot: "visitor_type",
      intents: ["new_idea", "partner_inquiry", "general_question", "just_browsing"],
      routes: {
        new_idea: "sector",
        partner_inquiry: "partner_type",
        general_question: "general_qa",
        just_browsing: "soft_close",
        fallback: "human_handoff",
      },
      suggestLinks: [],
    },
    sector: {
      say: ["Understood. Which **sector or domain** does this sit in — for example **education**, **climate**, **health**, **livelihoods**, or **governance**?"],
      sayAr: ["مفهوم. ما **القطاع أو المجال** الذي يندرج فيه هذا — مثل **التعليم**، أو **المناخ**، أو **الصحة**، أو **سبل العيش**، أو **الحوكمة**؟"],
      expectsSlot: "sector",
      intents: ["sector_named", "unsure_sector"],
      routes: {
        sector_named: "idea_stage",
        unsure_sector: "idea_stage",
        fallback: "idea_stage",
      },
    },
    idea_stage: {
      say: ["Thank you. Where does it stand today: a **concept**, an **informally tested approach**, or an **operating initiative with early results**?"],
      sayAr: ["شكراً لك. أين يقف اليوم: **فكرة**، أم **نهج جُرّب بشكل غير رسمي**، أم **مبادرة قائمة بنتائج أولية**؟"],
      expectsSlot: "idea_stage",
      intents: ["stage_concept", "stage_tested", "stage_running"],
      routes: {
        stage_concept: "layer_estimate_locate",
        stage_tested: "layer_estimate_design",
        stage_running: "layer_estimate_implement",
        fallback: "layer_estimate_locate",
      },
    },
    layer_estimate_locate: {
      say: ["That places you at the **Locate layer** — *diagnosing the ground and naming the binding constraint* before anything is built."],
      sayAr: ["هذا يضعك في **طبقة التحديد** — *تشخيص الواقع وتسمية القيد الملزم* قبل بناء أي شيء."],
      expectsSlot: null,
      autoNext: "timeline",
      suggestLinks: ["method", "instruments"],
    },
    layer_estimate_design: {
      say: ["That places you at the **Design layer**. You have early validation; the next step is **proving the model through costed instruments and a risk register**."],
      sayAr: ["هذا يضعك في **طبقة التصميم**. لديك تحقق مبكر؛ والخطوة التالية **إثبات النموذج عبر أدوات مدفوعة التكلفة وسجل مخاطر**."],
      expectsSlot: null,
      autoNext: "timeline",
      suggestLinks: ["method", "instruments", "cases"],
    },
    layer_estimate_implement: {
      say: ["That is a strong position — it suggests **Implement or Assure**, where the focus shifts to **embedded delivery, verification, and capability transfer**."],
      sayAr: ["هذا موقف قوي — يشير إلى **طبقة التنفيذ أو التأكيد**، حيث ينتقل التركيز إلى **التسليم المدمج، والتحقق، وتسليم القدرة**."],
      expectsSlot: null,
      autoNext: "timeline",
      suggestLinks: ["method", "cases", "partners"],
    },
    timeline: {
      say: ["What **timeline** should we plan against: the **coming month**, **this quarter**, or **exploratory for now**?"],
      sayAr: ["ما **الجدول الزمني** الذي نخطط على أساسه: **الشهر القادم**، أم **هذا الربع**، أم **استكشافي في الوقت الحالي**؟"],
      expectsSlot: "timeline",
      intents: ["timeline_urgent", "timeline_quarter", "timeline_exploratory"],
      routes: {
        timeline_urgent: "contact_capture",
        timeline_quarter: "contact_capture",
        timeline_exploratory: "contact_capture",
        fallback: "contact_capture",
      },
    },
    contact_capture: {
      say: ["Understood. The **final step**: who should the **TerraMorph team** follow up with? A **name**, an **email**, and the **best way to reach you**."],
      sayAr: ["مفهوم. **الخطوة الأخيرة**: مع من يتواصل **فريق تيرامورف**؟ **الاسم**، و**البريد الإلكتروني**، و**أفضل وسيلة للوصول إليك**."],
      expectsSlot: "contact_info",
      intents: ["contact_given", "contact_declined"],
      routes: {
        contact_given: "handoff_summary",
        contact_declined: "soft_close",
        fallback: "contact_capture_retry",
      },
    },
    contact_capture_retry: {
      say: ["That is entirely your choice. Should you wish a member of the **TerraMorph team** to follow up, a **name and email** are sufficient."],
      sayAr: ["هذا حقك تماماً. وإذا رغبت في متابعة من أحد أعضاء **فريق تيرامورف**، يكفي **الاسم والبريد الإلكتروني**."],
      expectsSlot: "contact_info",
      intents: ["contact_given", "contact_declined"],
      routes: {
        contact_given: "handoff_summary",
        contact_declined: "soft_close",
        fallback: "soft_close",
      },
    },
    partner_type: {
      say: ["Noted. Are you approaching this as a **funder**, a **government or development partner**, a **consultancy**, or in another capacity?"],
      sayAr: ["تم. هل تقترب من هذا كـ **مموّل**، أم **شريك حكومي أو تنموي**، أم **استشاري**، أم بصفتك أخرى؟"],
      expectsSlot: "partner_category",
      intents: ["partner_named", "unsure_partner"],
      routes: {
        partner_named: "contact_capture",
        unsure_partner: "contact_capture",
        fallback: "contact_capture",
      },
      suggestLinks: ["partners"],
    },
    general_qa: {
      say: ["I'm glad to help. You may ask about **TerraMorph**, the **LDIA delivery architecture**, or how **'Leverage for Good'** works in practice."],
      sayAr: ["يسعدني المساعدة. يمكنك السؤال عن **تيرامورف**، أو **هندسة LDIA للتسليم**، أو كيف تعمل **'الرافعة للخير'** عملياً."],
      expectsSlot: "free_question",
      intents: ["question_methodology", "question_services", "question_about", "question_partners", "question_contact", "done_asking"],
      routes: {
        question_methodology: "general_qa",
        question_services: "general_qa",
        question_about: "general_qa",
        question_partners: "general_qa",
        question_contact: "general_qa",
        done_asking: "soft_close",
        fallback: "human_handoff",
      },
      suggestLinks: ["method", "services", "about"],
      intentReplies: {
        question_methodology: "**TerraMorph relies on the LDIA delivery architecture** — **Locate, Design, Implement, Assure** — four layers that turn a mandate into a **verified, transferable result**.\n\n> *Each layer builds on the previous one, ensuring nothing is implemented without proper diagnosis and design.*",
        question_services: "**TerraMorph works as an advisory** in **strategy, policy, and transformation**: shaping ideas into **structured, fundable cases** and guiding them through **LDIA**.\n\n---\n**Core services:**\n- Strategic case development\n- Policy design & advocacy\n- Transformation roadmaps\n- LDIA implementation support",
        question_about: "**TerraMorph** is a **Cairo-based social cause advisory**, supported by a **vetted bench of associates** and a **community-facing practice**.\n\nWe work with governments, development partners, and funders to turn mandates into measurable outcomes.",
        question_partners: "**Partnerships take several forms** — each with a distinct route into the work:\n\n- **Funders** — philanthropic, blended finance, climate finance\n- **Government & development partners** — ministries, agencies, IFIs\n- **Consultancies** — specialist firms seeking local delivery capacity\n\n---\n*Each partnership is structured around a shared mandate and clear accountability.*",
        question_contact: "The fastest route is the **contact page** below. Alternatively, **tell me what you need** and I will record it for the team directly.",
      },
      intentRepliesAr: {
        question_methodology: "**تعتمد تيرامورف هندسة LDIA للتسليم** — **تحديد، تصميم، تنفيذ، تأكيد** — أربع طبقات تحوّل التكليف إلى **نتيجة موثّقة قابلة للتسليم**.\n\n> *كل طبقة تبني على سابقتها، لضمان عدم تنفيذ أي شيء دون تشخيص وتصميم مناسبين.*",
        question_services: "**تعمل تيرامورف كاستشارية** في **الاستراتيجية، السياسة، والتحول**: تصوغ الأفكار إلى **حالات منظمة وقابلة للتمويل**، وترافقها عبر **LDIA**.\n\n---\n**الخدمات الأساسية:**\n- تطوير الحالات الاستراتيجية\n- تصميم السياسات والمناصرة\n- خرائط طريق التحول\n- دعم تنفيذ LDIA",
        question_about: "**تيرامورف** هي **استشارية اجتماعية مقرها القاهرة**، يدعمها **فريق من الشركاء المفحوصين** وممارسة **موجهة للمجتمع**.\n\nنعمل مع الحكومات، وشركاء التنمية، والممولين لتحويل التكليفات إلى نتائج قابلة للقياس.",
        question_partners: "**تتخذ الشراكات أشكالاً عدة** — لكل شكل مسار مشاركة مختلف:\n\n- **الممولون** — تمويل خيري، تمويل مختلط، تمويل مناخي\n- **الشركاء الحكوميون والتنمويون** — وزارات، هيئات، مؤسسات مالية دولية\n- **الاستشاريون** — شركات متخصصة تبحث عن قدرة تسليم محلية\n\n---\n*كل شراكة تُبنى على تكليف مشترك ومساءلة واضحة.*",
        question_contact: "أسرع طريق هو **صفحة التواصل** أدناه. أو **أخبرني بما تحتاج إليه** وسأسجّله للفريق مباشرة.",
      },
    },
    handoff_summary: {
      say: ["Thank you. I have **recorded this for the TerraMorph team**, and a member will be in touch shortly. We appreciate you sharing your idea with us."],
      sayAr: ["شكراً لك. **سجّلت هذا لفريق تيرامورف**، وسيتواصل معك أحد أعضائه قريباً. نقدّر مشاركتك لفكرتك معنا."],
      terminal: true,
      suggestLinks: ["cases"],
    },
    soft_close: {
      say: ["Understood. You are welcome to return whenever you are ready to discuss an idea. Until then, take care."],
      sayAr: ["مفهوم. يسعدنا عودتك متى كنت مستعداً لمناقشة فكرة. إلى ذلك الحين، نتمنى لك يوماً طيباً."],
      terminal: true,
      suggestLinks: ["about"],
    },
    human_handoff: {
      say: ["That sits outside what I can resolve directly. I will **flag it for a member of the TerraMorph team** to follow up with you personally."],
      sayAr: ["هذا يتجاوز ما يمكنني حسمه مباشرة. **سأرفعه إلى أحد أعضاء فريق تيرامورف** لمتابعتك شخصياً."],
      terminal: true,
      suggestLinks: ["contact"],
    },
  },
} as const;

export const FLOW_LINKS: Record<string, { url: string; label: string; labelAr?: string }> = {
  method: { url: "/method/ldia", label: "The LDIA Architecture", labelAr: "هندسة LDIA المعمارية" },
  services: { url: "/for", label: "Advisory Services", labelAr: "خدمات الاستشارات" },
  about: { url: "/about", label: "About TerraMorph", labelAr: "عن شركة تيرامورف" },
  partners: { url: "/hub/development-partners", label: "Partnership Models", labelAr: "نماذج الشراكة" },
  cases: { url: "/evidence/case-studies", label: "Case Studies", labelAr: "دراسات الحالة" },
  contact: { url: "/contact", label: "Contact the Team", labelAr: "تواصل مع الفريق" },
};

export interface ChatInput {
  sessionId: string | null;
  message: string | null;
  lang: "en" | "ar";
  useSearch?: boolean;
  attachments?: ChatAttachment[];
  voiceGender?: "female" | "male"; // For gender-appropriate Arabic responses
}

export interface ChatOutput {
  sessionId: string;
  reply: string;
  state: string;
  terminal: boolean;
  slots: FlowSlot;
  links: Array<{ id: string; url: string; label: string }>;
  search_used?: boolean;
  suggestions?: string[];
  citations?: Array<{ id: string; title: string; url?: string }>;
  brief?: {
    summary: string;
    fields: Array<{ id: string; label: string; value: string }>;
    progress: number;
  };
}

function withAttachmentContext(message: string | null, attachments?: ChatAttachment[]): string | null {
  if (!attachments || attachments.length === 0) return message;
  const names = attachments.map((a) => a.name).filter(Boolean).join(", ");
  const textSnippets = attachments
    .map((a) => (a.text ? `${a.name}: ${a.text.slice(0, 500)}` : ""))
    .filter(Boolean)
    .join("\n");
  const prefix = names ? `[Attachments: ${names}]` : "[Attachments]";
  const base = message?.trim() || "I shared attachments for context.";
  return textSnippets ? `${prefix}\n${textSnippets}\n\n${base}` : `${prefix}\n${base}`;
}

function buildSuggestions(stateName: string, lang: "en" | "ar"): string[] {
  const en: Record<string, string[]> = {
    greeting: ["I have a new idea", "I want to partner", "Tell me about LDIA", "I'm just browsing"],
    clarify_intent: ["New idea or initiative", "Partnership inquiry", "General question"],
    sector: ["Education", "Climate", "Health", "Livelihoods", "Governance"],
    idea_stage: ["Just a concept", "Tested informally", "Already running"],
    timeline: ["Within a month", "This quarter", "Exploratory for now"],
    contact_capture: ["Share my contact details", "I'd rather not share now"],
    contact_capture_retry: ["Here's my name and email", "Skip for now"],
    partner_type: ["Funder", "Government / development partner", "Consultancy", "Other"],
    general_qa: ["How does LDIA work?", "What services do you offer?", "How can I contact the team?", "I'm done for now"],
  };
  const ar: Record<string, string[]> = {
    greeting: ["لدي فكرة جديدة", "أريد الشراكة", "أخبرني عن LDIA", "أتصفح فقط"],
    clarify_intent: ["فكرة أو مبادرة", "استفسار شراكة", "سؤال عام"],
    sector: ["التعليم", "المناخ", "الصحة", "سبل العيش", "الحوكمة"],
    idea_stage: ["مجرد فكرة", "تم اختبارها بشكل غير رسمي", "تعمل بالفعل"],
    timeline: ["خلال شهر", "هذا الربع", "استكشافي الآن"],
    contact_capture: ["سأشارك بيانات التواصل", "أفضل عدم المشاركة الآن"],
    contact_capture_retry: ["هذا اسمي وبريدي الإلكتروني", "تخطي الآن"],
    partner_type: ["مموّل", "شريك حكومي/تنموي", "استشاري", "أخرى"],
    general_qa: ["كيف تعمل LDIA؟", "ما الخدمات التي تقدمونها؟", "كيف أتواصل مع الفريق؟", "انتهيت الآن"],
  };
  return (lang === "ar" ? ar : en)[stateName] ?? [];
}

function buildBrief(slots: FlowSlot, lang: "en" | "ar") {
  const labels = lang === "ar"
    ? { visitorType: "نوع الزائر", sector: "القطاع", stage: "المرحلة", timeline: "الجدول الزمني", partner: "نوع الشريك", name: "الاسم", email: "البريد", phone: "الهاتف" }
    : { visitorType: "Visitor type", sector: "Sector", stage: "Stage", timeline: "Timeline", partner: "Partner type", name: "Name", email: "Email", phone: "Phone" };
  const fields = [
    { id: "visitorType", label: labels.visitorType, value: String(slots.visitorType ?? "") },
    { id: "sector", label: labels.sector, value: String(slots.sector ?? "") },
    { id: "stage", label: labels.stage, value: String(slots.stage ?? slots.idea_stage ?? "") },
    { id: "timeline", label: labels.timeline, value: String(slots.timeline ?? "") },
    { id: "partnerCategory", label: labels.partner, value: String(slots.partnerCategory ?? "") },
    { id: "name", label: labels.name, value: String(slots.name ?? "") },
    { id: "email", label: labels.email, value: String(slots.email ?? "") },
    { id: "phone", label: labels.phone, value: String(slots.phone ?? "") },
  ].filter((f) => f.value);
  const total = 6;
  const progress = Math.min(100, Math.round((fields.length / total) * 100));
  const summary = fields.length
    ? (lang === "ar" ? `تم التقاط ${fields.length} من عناصر موجز الاستقبال.` : `Captured ${fields.length} intake brief detail${fields.length === 1 ? "" : "s"}.`)
    : (lang === "ar" ? "ابدأ المحادثة لبناء موجز الاستقبال." : "Start the conversation to build your intake brief.");
  return { summary, fields, progress };
}

export async function handleChat(input: ChatInput): Promise<ChatOutput> {
  const lang = input.lang ?? "en";
  const useSearch = input.useSearch ?? false;
  const voiceGender = input.voiceGender ?? "female"; // Default to female
  const effectiveMessage = withAttachmentContext(input.message ?? null, input.attachments);

  // Resolve or create session
  let sessionId: string = input.sessionId ?? crypto.randomUUID();
  let rec = morpheSessions.get(sessionId);
  if (!rec) {
    sessionId = crypto.randomUUID();
    morpheSessions.create(sessionId, lang);
    rec = morpheSessions.get(sessionId);
    if (!rec) throw new Error("Failed to create Morphe session");
  }

  // If the user sent a message AND knowledge search is enabled, check the knowledge base first.
  // Knowledge questions are answered directly without advancing the flow
  // state, so asking "what is LDIA?" mid-conversation won't derail intake.
  if (effectiveMessage && useSearch) {
    const kb = findKnowledgeAnswer(effectiveMessage, lang);
    if (kb) {
      let reply = lang === "ar" ? kb.entry.ar : kb.entry.en;
      // Apply gender-appropriate Arabic for KB responses
      if (lang === "ar" && voiceGender === "female") {
        reply = reply
          .replace(/أخبرني/g, "أخبريني")
          .replace(/يجلبك/g, "يجلبكِ")
          .replace(/يساعدك/g, "يساعدكِ")
          .replace(/تحمله/g, "تحملينه")
          .replace(/رفيقك/g, "رفيقتك")
          .replace(/رفيق الاستقبال/g, "رفيقة الاستقبال")
          .replace(/رفيقك في الاستقبال/g, "رفيقتك في الاستقبال");
      }
      
      return {
        sessionId,
        reply,
        state: rec.state,
        terminal: false,
        slots: { ...rec.slots },
        links: (kb.entry.links ?? []).map((l) => ({
          id: l.id,
          url: l.url,
          label: lang === "ar" && l.labelAr ? l.labelAr : l.label,
        })),
        search_used: true,
        citations: (kb.entry.links ?? []).map((l) => ({ id: l.id, title: lang === "ar" && l.labelAr ? l.labelAr : l.label, url: l.url })),
        suggestions: buildSuggestions(rec.state, lang),
        brief: buildBrief(rec.slots, lang),
      };
    }
  }

  const engine = new FlowEngine(classifier, FLOW_CONFIG, FLOW_LINKS);
  const result = engine.step(rec, effectiveMessage, lang, voiceGender);

  // Persist session state
  morpheSessions.set(sessionId, {
    state: result.state,
    slots: result.slots,
    lang,
    history: rec.history,
    createdAt: rec.createdAt,
    lastAccessed: Date.now(),
  });

  // On terminal handoff with contact info, persist as a lead Submission.
  // Non-blocking: a chat must never fail because lead persistence failed.
  if (result.terminal && (result.slots.email || result.slots.phone || result.slots.name || result.slots.rawContactText)) {
    void captureLead(result.slots, sessionId, lang).catch((err) => {
      console.error("Morphe lead persistence failed:", err);
    });
  }

  return {
    sessionId,
    reply: result.reply,
    state: result.state,
    terminal: result.terminal,
    slots: result.slots,
    links: result.links.map((l) => ({ id: l.id, url: l.url, label: l.label })),
    search_used: false,
    suggestions: buildSuggestions(result.state, lang),
    brief: buildBrief(result.slots, lang),
  };
}

async function captureLead(slots: FlowSlot, sessionId: string, lang: "en" | "ar"): Promise<void> {
  const payload: Record<string, unknown> = {
    source: "morphe",
    sessionId,
    lang,
    sector: slots.sector,
    stage: slots.stage,
    timeline: slots.timeline,
    partnerCategory: slots.partnerCategory,
    visitorType: slots.visitorType,
    rawContactText: slots.rawContactText,
  };

  const workspaceId = await getPublicWorkspaceId()
  await createSubmission({
    workspaceId,
    kind: "MORPHE_LEAD",
    email: slots.email ?? undefined,
    name: slots.name ?? undefined,
    message: slots.rawContactText ?? undefined,
    source: "morphe",
    payload,
  });
}

export async function getHealth() {
  return {
    status: "ok",
    service: "morphe",
    model: classifier.constructor.name,
    intents: classifier.labels.length,
    sessions: morpheSessions.size(),
  };
}
