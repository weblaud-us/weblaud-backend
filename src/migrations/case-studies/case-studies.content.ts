/**
 * Fourteen additional portfolio case studies, written against the service
 * lines on weblaud.com.
 *
 * Every entry is an ILLUSTRATIVE architecture example (see PUBLICATION_STATUSES
 * in project.schema.ts): it describes a problem teams commonly have and the
 * approach we would take. None names a client, claims delivered work or carries
 * an outcome figure. `businessImpact` says what to measure, not what was
 * achieved, so nothing here needs evidence the company does not hold.
 *
 * Images are not part of this file: they live in scripts/output/case-study-images.json
 * and are uploaded to our own storage by scripts/seed-case-studies.ts.
 */

export interface CaseStudySeed {
  slug: string;
  name: string;
  description: string;
  featureList: string[];
  problem: string;
  solution: string;
  techStack: string[];
  businessImpact: string;
}

export const CASE_STUDY_EVIDENCE_NOTES =
  'Illustrative architecture example written 2026-11-09 from the service lines on weblaud.com. Not delivered client work: it names no client and carries no outcome figures. Move to "verified" only with written evidence and the client\'s permission recorded here.';

export const CASE_STUDIES: CaseStudySeed[] = [
  {
    slug: 'school-management-lms-platform',
    name: 'School Management & LMS Platform',
    description:
      'A school management and LMS platform that keeps attendance, grades, fees and parent messaging in one system, with access set by role.',
    featureList: [
      'Attendance, timetables and gradebook on one student record',
      'Guardian portal with fee status, results and announcements',
      'Course material, assignments and online submissions',
      'Role-based access for admins, teachers, students and guardians',
    ],
    problem:
      'Schools usually run on a patchwork: attendance on paper, grades in spreadsheets, fees in an accounting tool and parent updates in a messaging group. Each piece is kept by a different person, so the same student exists in four places and the four copies disagree. Teachers re-enter data they have already entered, and families ask the front office questions the system should be able to answer.',
    solution:
      'One platform with a single student record at its centre. Teachers mark attendance from a phone or laptop, and that entry feeds the gradebook, the timetable and the guardian view without being typed again. Fees are tracked per student with reminders and receipts, and a course area holds lesson material, assignments and submissions. Permissions follow roles, so a guardian only ever sees their own children and a teacher only their own classes. The data model is built around terms and classes from day one, because adding academic years to a flat schema later is where most school systems start to hurt. Reports for administrators come from the same records instead of being exported and merged by hand.',
    techStack: ['Next.js', 'Node.js', 'PostgreSQL', 'Redis', 'AWS', 'Docker'],
    businessImpact:
      'Before rollout, record how long attendance, report cards and fee reconciliation take today. After launch, measure the same tasks again, along with parent queries to the front office and the share of records corrected after entry.',
  },
  {
    slug: 'multi-outlet-restaurant-pos-kitchen-display',
    name: 'Restaurant POS & Kitchen Display',
    description:
      'A point-of-sale and kitchen display system for multi-outlet restaurants: orders from the till, tablet or QR menu reach the right station in seconds.',
    featureList: [
      'Till, waiter tablet and QR table ordering on one order pipeline',
      'Kitchen display with station routing and ticket timers',
      'Menu, pricing and tax set once and pushed to every outlet',
      'Offline mode that queues orders when the internet drops',
    ],
    problem:
      'A restaurant group with several outlets tends to end up with menus that differ slightly in every location, prices changed over the phone and end-of-day sales reported as a photo of a printed slip. In the kitchen, paper tickets get lost or misread at the busiest hour. When the internet drops, the till stops, and nobody can say what was sold until someone adds it up by hand.',
    solution:
      'Menu, prices and tax rules live in one central admin and are pushed to each outlet. Orders from the till, a waiter tablet or a QR code at the table go to a kitchen display that splits tickets by station: grill, cold, drinks. Every ticket carries a timer, so a slow table is visible before the guest complains. The terminal keeps taking orders offline by storing them locally and syncing when the connection returns, which matters more in a restaurant than in almost any other setting. Stock is deducted as dishes are sold, and a manager dashboard compares outlets on sales mix, voids and ticket times.',
    techStack: [
      'React',
      'Node.js',
      'PostgreSQL',
      'Redis',
      'Socket.IO',
      'Stripe',
    ],
    businessImpact:
      'Compare order-to-pass time, voids and remakes, stock variance and end-of-day close time against a baseline taken before launch, outlet by outlet.',
  },
  {
    slug: 'property-management-tenant-portal',
    name: 'Property Management Tenant Portal',
    description:
      'A property management platform with a tenant portal for rent, maintenance requests and documents, plus a back office for leases and owner statements.',
    featureList: [
      'Tenant portal with online rent payment and receipts',
      'Maintenance requests with photos, status and vendor assignment',
      'Lease, unit and renewal tracking with reminders',
      'Owner statements generated from ledger entries',
    ],
    problem:
      'Small and mid-sized property managers often run on email, a shared spreadsheet and a card reader. A leaking tap is reported by text, forwarded to a plumber and never logged. Rent arrives through three channels and gets matched to units by hand at month end. Lease renewals are remembered by whoever happens to be paying attention.',
    solution:
      'Every unit, lease and tenant sits in one record. Tenants log in to pay rent, upload a photo of a problem and watch the request move from received to scheduled to fixed. Payments post to a ledger automatically, with a clear trail for late fees and part payments. The back office sees leases expiring in the next ninety days, vacancy by building and open maintenance by age. Owners get a statement built from the same ledger instead of a spreadsheet someone assembled over the weekend. Leases and inspection reports are stored against the unit, with access limited by role.',
    techStack: ['Next.js', 'Node.js', 'PostgreSQL', 'Stripe', 'AWS', 'Redis'],
    businessImpact:
      'Measure days to collect rent, maintenance requests open past their target date, hours spent on month-end reconciliation and the share of renewals handled before the lease expired.',
  },
  {
    slug: 'wellness-coaching-mobile-app-wearable-sync',
    name: 'Wellness Coaching App with Wearables',
    description:
      'A cross-platform wellness coaching app that reads activity and sleep data from wearables, so coaches adjust plans from real numbers, not self-reports.',
    featureList: [
      'Consent-based sync with Apple Health and Health Connect',
      'Coach dashboard with trends and a short list of members slipping',
      'Personalised plans and in-app messaging',
      'Reminders and streaks that members can turn off',
    ],
    problem:
      'Coaches usually rely on what members remember to report: how they slept, how many days they trained, how the week went. By the time a drop-off shows up in a check-in, the member has often already disengaged. Meanwhile most members already wear a watch or carry a phone that records this data, and it sits unused in another app.',
    solution:
      'A Flutter app for iOS and Android connects to Apple Health and Google Health Connect, asking permission separately for each type of data the member is willing to share. A backend normalises what arrives, since every device reports steps, sleep and heart rate a little differently. Coaches get a dashboard of trends and a short list of members whose activity has slipped, so attention goes where it is needed. Plans and messages live in the same app. Health data is encrypted, collected only with consent and deletable by the member, and raw device data is kept apart from coaching notes.',
    techStack: ['Flutter', 'Node.js', 'PostgreSQL', 'Firebase', 'AWS', 'Redis'],
    businessImpact:
      'Track weekly active members, plan completion, coach time per member and 90-day retention against a cohort that used the previous process.',
  },
  {
    slug: 'multi-vendor-marketplace-split-payments',
    name: 'Multi-Vendor Marketplace Platform',
    description:
      'A multi-vendor marketplace where buyers check out once and each payment is split between sellers and the platform, with scheduled payouts.',
    featureList: [
      'Vendor onboarding with identity checks and storefront pages',
      'Split payments and scheduled payouts through Stripe Connect',
      'Order, shipping and dispute workflow for each vendor',
      'Configurable commission rules and platform-wide reporting',
    ],
    problem:
      'Marketplaces get hard at the point where money moves. A buyer orders from three sellers and pays once, but each seller needs their own share, minus commission, at the right time, with refunds and disputes handled fairly. Teams that start with manual bank transfers and a spreadsheet find the process breaks as soon as volume picks up.',
    solution:
      'Vendors onboard through a guided flow that collects identity and bank details through the payment provider, so sensitive data never lands in the platform database. One cart can hold items from several sellers; at checkout the payment is split and each vendor sees only their own orders. Commission rules can be set by category or vendor, and payouts run on a schedule with a visible ledger. Refunds and disputes follow a defined workflow, so a seller is not paid for an order that was reversed. Catalogue and product pages are server-rendered for speed and discoverability, with product schema markup on every listing.',
    techStack: [
      'Next.js',
      'Node.js',
      'PostgreSQL',
      'Stripe',
      'Elasticsearch',
      'AWS',
    ],
    businessImpact:
      'Watch seller activation rate, time from order to payout, dispute rate and first-attempt payment success, plus the finance hours previously spent matching payouts by hand.',
  },
  {
    slug: 'hr-payroll-attendance-geofenced-app',
    name: 'HR, Payroll & Attendance App',
    description:
      'An HR, payroll and attendance system with a mobile check-in app that verifies location, so timesheets, leave and pay runs share one source.',
    featureList: [
      'Mobile check-in with optional geofencing for site staff',
      'Leave requests and approval chains with live balances',
      'Payroll runs with configurable allowances and deductions',
      'Payslips delivered in the employee app, with an audit log',
    ],
    problem:
      'In growing companies attendance lives in a paper register or a biometric device, leave is approved in chat and payroll is worked out in a spreadsheet by one careful person. Disputes about hours are settled from memory. When that person is away, nobody is quite sure how a bonus or a deduction was calculated.',
    solution:
      'Employees check in from a mobile app, with optional geofencing for site-based staff so a check-in only counts at an approved location. Leave requests follow the approval chain the company already uses, and balances update on their own. Payroll rules for overtime, allowances and deductions are stored as configuration instead of formulas buried in a spreadsheet, so a pay run can be reviewed and reproduced. Payslips go to the employee app and every change lands in an audit log. Location is read only at the moment of check-in and kept only as long as company policy requires.',
    techStack: ['Flutter', 'Node.js', 'PostgreSQL', 'Redis', 'AWS', 'Docker'],
    businessImpact:
      'Compare hours spent preparing each pay run, attendance or pay disputes per month and the time leave requests wait for approval, before and after launch.',
  },
  {
    slug: 'on-demand-home-services-booking-app',
    name: 'On-Demand Home Services App',
    description:
      'An on-demand home services app that matches customers with vetted professionals and handles booking and payment, with a separate app for providers.',
    featureList: [
      'Customer app with booking, live job status and in-app payment',
      'Provider app with job offers, schedule and earnings',
      'Matching by skill, service area and availability',
      'Ratings, reviews and a support escalation path',
    ],
    problem:
      'Booking a cleaner or an electrician usually means calling around, waiting for a callback and agreeing a price by text. For providers, work arrives unevenly and getting paid depends on chasing the customer. For the business running the service, quality control is a pile of phone calls.',
    solution:
      'Two Flutter apps share one API. Customers choose a service, pick a slot, see a price before they confirm and pay in the app. A matching service ranks available providers by skill, travel distance and recent ratings, then offers the job with a short window to accept and falls back to the next candidate. Providers see their schedule, navigate to the address and mark progress, which the customer follows live. Payment is held until the job is marked complete and rated. An admin console covers onboarding, verification documents, disputes and service-area configuration.',
    techStack: ['Flutter', 'Node.js', 'MongoDB', 'Redis', 'Firebase', 'Stripe'],
    businessImpact:
      'Measure the share of requests matched inside the target window, repeat booking rate, provider acceptance rate and support contacts per hundred jobs.',
  },
  {
    slug: 'ai-sales-call-summarizer-crm-sync',
    name: 'AI Sales Call Summarizer for CRM',
    description:
      'An AI sales call summarizer that transcribes meetings, pulls out next steps and objections, and writes notes to the CRM once a rep has reviewed them.',
    featureList: [
      'Call ingestion with speaker-labelled transcripts',
      'Structured extraction of next steps, objections and stakeholders',
      'CRM write-back only after the rep approves the draft',
      'Evaluation set that tracks summary quality across model changes',
    ],
    problem:
      "Reps know they should log every call, and many do not, or they write two lines from memory hours later. The details that matter, like who raised a pricing concern or what was promised for next week, stay in the rep's head or a notebook. Managers forecast from partial notes.",
    solution:
      'Recordings from the meeting tool are transcribed with speaker labels. A language model then extracts a fixed structure: attendees and roles, stated needs, objections, commitments and next steps, each tied to a timestamp in the transcript so a rep can check it. The rep sees a draft, and nothing is written to the CRM until they approve or edit it. Prompts and models are tested against a set of calls labelled by hand, and that test reruns on every change so quality does not drift unnoticed. Recording consent, retention and redaction of sensitive details are handled in the pipeline instead of being left to chance.',
    techStack: ['Python', 'FastAPI', 'PostgreSQL', 'Redis', 'AWS', 'Docker'],
    businessImpact:
      'Measure CRM fields completed per call, minutes reps spend on notes, the share of drafts accepted with little editing and the factual error rate found in a reviewed sample.',
  },
  {
    slug: 'semantic-product-search-recommendations',
    name: 'Semantic Product Search Engine',
    description:
      'A semantic product search layer that understands intent, like "waterproof jacket for light hiking", and finds products where keyword search finds none.',
    featureList: [
      'Hybrid search blending keywords with vector similarity',
      'Typo tolerance, synonyms and filters that behave predictably',
      'Related-product recommendations from catalogue and behaviour',
      'Query analytics that surface searches with no good result',
    ],
    problem:
      'Keyword search fails the moment a shopper describes what they want instead of naming it. A search for "warm jacket for wet weather" returns nothing because no product title contains those words. Merchants only find out when they read exit-rate reports, and they fix it by adding synonyms one at a time.',
    solution:
      'Products are embedded from their titles, descriptions and attributes and stored in a vector index alongside a conventional keyword index. At query time the two result sets are blended, so exact matches such as a model number still win while descriptive queries find sensible products. Filters, stock status and margin rules apply after retrieval, so ranking cannot surface something that is unavailable. Recommendations use the same embeddings plus recent behaviour. A query log highlights searches with weak or empty results, which gives the merchandising team a short list to act on instead of guessing. A caching layer keeps response times predictable.',
    techStack: [
      'Python',
      'FastAPI',
      'PostgreSQL',
      'Elasticsearch',
      'Redis',
      'AWS',
    ],
    businessImpact:
      'Compare search-to-purchase conversion, the share of searches with no results and the click position of the first purchased item between a control group on the old search and visitors on the new one.',
  },
  {
    slug: 'iot-smart-farm-monitoring-dashboard',
    name: 'IoT Smart Farm Monitoring',
    description:
      'An IoT monitoring platform for greenhouses and farms: soil, humidity and temperature sensors stream to a live dashboard and alert when readings drift.',
    featureList: [
      'MQTT ingestion from low-power field sensors',
      'Live dashboards and history for each growing zone',
      'Threshold and trend alerts by SMS or push notification',
      'Irrigation and ventilation control with manual override',
    ],
    problem:
      'Growers check conditions by walking the rows. A pump fails overnight or a vent sticks, and the first sign is a damaged crop. Where sensors exist, they often report to a vendor app that cannot be combined with anything else, and nobody is alerted when readings start to drift.',
    solution:
      'Sensors publish readings over MQTT through a gateway that buffers data when the connection is poor, which in rural areas it often is. A time-series store keeps the history, and a dashboard shows each zone live with charts for the past day, week and season. Alerts fire on thresholds and on trends, such as soil moisture dropping faster than usual, and reach the right person by SMS or push. Irrigation and ventilation can run on rules, always with a manual override and a log of who changed what. Each device has its own credentials, so a lost sensor can be revoked without touching the rest.',
    techStack: [
      'React',
      'Node.js',
      'PostgreSQL',
      'Redis',
      'MQTT',
      'Docker',
      'AWS',
    ],
    businessImpact:
      'Measure the time from a fault to a person being alerted, crop loss traced to equipment faults, water and energy use per zone and hours spent on manual inspection rounds.',
  },
  {
    slug: 'omnichannel-customer-messaging-inbox',
    name: 'Omnichannel Customer Inbox',
    description:
      'An omnichannel customer inbox that merges web chat, email and messaging apps into one queue, so agents see the whole conversation on any channel.',
    featureList: [
      'Web chat, email and messaging channels in one inbox',
      'Real-time conversation updates over WebSockets',
      'Assignment rules, internal notes and canned replies',
      'Conversation history linked to the customer record',
    ],
    problem:
      'Customers write on whichever channel is closest: the chat widget, an email, a message to the business number. Support teams end up with three tools, so a customer who emails after chatting has to explain everything again. Nobody can say which conversations have been waiting longest.',
    solution:
      'Each channel connects to a common conversation model, so a message is a message wherever it came from. Agents work from a single queue with assignment rules by topic, language or load, and with internal notes that customers never see. Updates are pushed over WebSockets, so two agents do not answer the same message. Every conversation links to the customer record and earlier contacts. Outgoing messages are queued and retried when a channel provider is slow, with delivery status visible to the agent. A reporting view shows waiting time and workload by agent and channel.',
    techStack: [
      'React',
      'Node.js',
      'Socket.IO',
      'PostgreSQL',
      'Redis',
      'RabbitMQ',
    ],
    businessImpact:
      'Measure first response time, time to resolution, conversations handled per agent and the share of customers who have to repeat themselves after switching channels.',
  },
  {
    slug: 'event-ticketing-qr-checkin-platform',
    name: 'Event Ticketing & QR Check-In',
    description:
      'An event ticketing platform with online sales, QR-code tickets and a door-scanning app, built to stay reliable in the minutes when most of the crowd arrives.',
    featureList: [
      'Ticket sales with tiers, promo codes and waitlists',
      'Signed QR tickets delivered by email and wallet pass',
      'Door-scanning app that works offline and blocks duplicates',
      'Live sales and attendance dashboard for organisers',
    ],
    problem:
      'The hard part of ticketing is not selling tickets, it is the ten minutes before doors open. Everyone arrives at once, venue wifi is poor and a screenshot of a QR code can be shared with friends. On the sales side, a popular event can overwhelm a basic checkout and oversell the venue.',
    solution:
      'Inventory is reserved atomically at checkout, so two buyers cannot take the last seat, and held tickets expire if payment is not completed. Each ticket carries a signed QR code that the scanning app can verify without a network call. Scanners sync with each other when they can and fall back to local checks when they cannot, with duplicate scans flagged. During high demand a queue sits in front of checkout so the site slows down gracefully instead of failing. Organisers watch sales and check-ins live and can export attendee lists under the consent rules that apply where they operate.',
    techStack: [
      'Next.js',
      'Node.js',
      'PostgreSQL',
      'Redis',
      'Stripe',
      'Flutter',
    ],
    businessImpact:
      'Measure checkout success during on-sale peaks, average time through the door, duplicate-entry attempts caught and manual reconciliations needed after the event.',
  },
  {
    slug: 'kubernetes-cicd-platform-migration',
    name: 'Kubernetes & CI/CD Migration',
    description:
      'A Kubernetes and CI/CD migration for a growing SaaS team: infrastructure as code, automated releases with rollback, and staging that mirrors production.',
    featureList: [
      'Infrastructure as code with Terraform',
      'CI/CD pipelines with automated tests and gated releases',
      'Containerised services on Kubernetes with autoscaling',
      'Monitoring, alerting and one-command rollback',
    ],
    problem:
      "Many early products deploy by logging in to a server and running a script from someone's laptop. It works until the one person who knows the script is on leave, or until staging drifts so far from production that a release behaves differently live. Releases get scheduled for quiet hours because they are frightening.",
    solution:
      'The first step is writing down what runs today and defining it in Terraform, so environments can be recreated rather than remembered. Services are containerised and moved to Kubernetes only where the scale justifies it; smaller workloads may well stay simpler. A pipeline runs the tests, builds an image, deploys to staging and promotes to production after a check, with rollback a single command. Secrets move out of config files into a managed store. Dashboards and alerts follow the four golden signals of latency, traffic, errors and saturation, so the team hears about a problem before customers do. Runbooks are part of the handover, because a platform only one person understands has just moved the risk.',
    techStack: [
      'Kubernetes',
      'Terraform',
      'Docker',
      'GitHub Actions',
      'AWS',
      'Nginx',
    ],
    businessImpact:
      'Track deployment frequency, lead time from merge to production, change failure rate, time to restore service and the hours engineers spend on release work.',
  },
  {
    slug: 'client-project-portal-for-agencies',
    name: 'Client Project Portal for Agencies',
    description:
      'A client project portal for agencies and studios: progress, approvals, files, invoices and change requests in one place, not scattered across email.',
    featureList: [
      'Milestone updates clients can follow without another meeting',
      'Approvals and change requests with a recorded decision',
      'Files and comments attached to each deliverable',
      'Invoices, time tracking and payment status in one system',
    ],
    problem:
      "Agencies and studios commonly run client work across email, chat, a shared drive and a separate invoicing tool. Clients ask where things stand because the answer is in someone else's inbox. Scope creep starts with an offhand message that nobody recorded as a change.",
    solution:
      "Each project gets one place that the client and the team both open. Updates are posted against milestones, files and comments attach to the deliverable they belong to, and approvals are explicit: a client approves a design or declines it with a reason, and the decision is timestamped. Change requests have their own flow with an estimate, so extra work is agreed before it happens instead of argued about afterwards. Time entries and invoices sit in the same system, with payment status visible. Access is scoped per client so one company never sees another's work, and email digests mean nobody has to log in just to stay informed.",
    techStack: ['React', 'Node.js', 'MongoDB', 'Redis', 'AWS', 'Stripe'],
    businessImpact:
      'Measure approval turnaround, email threads per project, scope changes agreed in writing versus after the fact, and days from milestone completion to invoice payment.',
  },
];
