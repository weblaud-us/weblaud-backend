import type { Insight, InsightImage } from '../../modules/insights/schemas/insight.schema';

type EditorialImage = Pick<InsightImage, 'alt' | 'caption'> & { file: string };
type EditorialSection = { heading: string; text: string; image?: EditorialImage };
type ProductInsight = Pick<Insight, 'slug' | 'title' | 'summary' | 'directAnswer' | 'keyTakeaways' | 'seoTitle' | 'seoDescription' | 'author'> & {
  category: 'Operations' | 'AI & ML';
  relatedProduct: NonNullable<Insight['relatedProduct']>;
  coverImage: EditorialImage;
  content: EditorialSection[];
};

const AUTHORS = {
  sakib: {
    name: 'Sakib Al Jaber',
    role: 'Lead Software Engineer',
    avatarUrl: 'https://res.cloudinary.com/dh3gacfhp/image/upload/v1786385531/team-avatars/cb7a064a-afc5-45af-bdc1-f5dbe98fa0d8-sakib_w.png',
  },
  kazi: {
    name: 'Kazi Md. Arif Ishtique',
    role: 'Senior Software Engineer',
    avatarUrl: 'https://res.cloudinary.com/dh3gacfhp/image/upload/v1786385534/team-avatars/b7ec166a-e8e0-4567-8b9b-c77e1ee8f8dc-ishtique.png',
  },
  jubayed: {
    name: 'Jubayed Islam',
    role: 'Software Engineer',
    avatarUrl: 'https://res.cloudinary.com/dh3gacfhp/image/upload/v1786385539/team-avatars/0307d26b-6b7b-418a-85a6-063820296250-Jubayed.png',
  },
} satisfies Record<string, Insight['author']>;

export const PRODUCT_INSIGHTS: ProductInsight[] = [
  {
    "slug": "ai-receptionist-dental-practices-missed-calls",
    author: AUTHORS.sakib,
    "title": "AI Receptionist for Dental Practices: How LaudLine Handles Missed Calls",
    "seoTitle": "AI Receptionist for Dental Practices | LaudLine",
    "summary": "See how a dental AI receptionist can cover busy lines and after-hours calls, help book consultations and hand enquiries back to your front desk.",
    "relatedProduct": "laudline",
    "category": "Operations",
    "coverImage": {
      "file": "dental-missed-calls.webp",
      "alt": "A desk telephone at a dental reception while a member of staff helps a visitor"
    },
    "directAnswer": "An AI receptionist can answer dental calls that staff cannot pick up during busy periods, lunch breaks and after hours. LaudLine’s voice agent, Ava, answers in the practice’s name, handles configured enquiries, books eligible consultations through Cliniko and routes calls that need a person according to the practice’s instructions.",
    "keyTakeaways": [
      "Start with overflow or after-hours coverage and give your team clear handover rules.",
      "Separate routine enquiries, eligible consultation bookings and calls that need staff attention.",
      "Measure attended appointments and callback work alongside how many calls were answered."
    ],
    "content": [
      {
        "heading": "Where do dental practices miss calls?",
        "text": "The busiest moment at a dental front desk can also be the worst time to answer the phone. One patient is checking in, another needs help at the desk, and someone calling for a first consultation hears a busy line. A practice can have a well staffed reception and still miss a call whenever those tasks overlap.\n\nLook at three windows separately. During a busy line, callers need a quick answer while staff finish with the patient in front of them. At lunch, a practice may have a short, predictable gap in coverage. After hours, callers need clear expectations about what can be handled now and when a human will follow up. Pull a week or two of phone logs and record when calls were missed, whether they reached voicemail, and which ones staff eventually returned. That will help you select the first coverage window.",
        "image": {
          "file": "dental-coverage-windows.webp",
          "alt": "Three dental reception coverage windows: busy line, lunch break and after hours",
          "caption": "Start the pilot in the window where missed calls create the most work."
        }
      },
      {
        "heading": "What happens when a call reaches LaudLine?",
        "text": "A practice can direct unanswered calls to Ava, LaudLine’s voice agent. Ava answers using the practice’s name. A caller asking a routine question can get an answer based on the practice’s setup. A caller looking for an eligible consultation can be offered a slot if Cliniko has availability for that booking type. An enquiry staff need to review can be flagged for follow-up. Check your own phone provider’s forwarding options before installing anything, including the delay before an unanswered call is forwarded.\n\nConsider an illustrative scenario. A caller rings during lunch about a cosmetic consultation and can only come on Fridays. The receptionist should follow the practice’s rules for which consultation can be booked, check available slots, confirm the agreed details and leave the team enough context to follow up. If no suitable slot is available, the next step should follow the practice’s instructions. A fallback message can save time when it tells the team why the caller rang and what the caller expects to happen next.",
        "image": {
          "file": "dental-call-routing.webp",
          "alt": "Unanswered dental calls go to Ava and can end in a routine answer, a booking or a staff handover",
          "caption": "A practice defines what Ava can handle and what staff need to review."
        }
      },
      {
        "heading": "Which calls should staff handle?",
        "text": "Write down which appointment types may be booked, who owns callbacks and what information is needed in a handover. Keep billing disputes, exceptions to booking rules and questions requiring a dentist’s judgment with your team. For callers reporting something urgent, configure and test the practice’s approved escalation wording and process. Review the result with the person responsible for front desk procedures before opening a pilot to callers.\n\nDecide where staff will check summaries and what happens when the designated person is absent. A handover that sits unread is another missed call. Test one call of each kind before enabling a forwarding rule. Use invented names and test appointments for those rehearsals."
      },
      {
        "heading": "How do you know if it helps?",
        "text": "Track how many calls were forwarded, how many ended with a useful answer, how many consultations were booked and how many of those appointments were attended. Ask staff to record how long they spend on callbacks and corrections. Compare similar days and time windows so that a holiday or a change in opening hours does not explain the difference.\n\nIf most callers would have booked after a callback, count the time staff saved handling those calls. Treat bookings as incremental only when the evidence supports it. Use the [AI receptionist ROI worksheet](/insights/ai-receptionist-roi) to estimate the impact and the [Cliniko booking guide](/insights/cliniko-appointment-booking-laudline) to design your test calls."
      },
      {
        "heading": "Can LaudLine cover only calls my team misses?",
        "text": "Yes. LaudLine is designed for busy lines, lunch breaks and after-hours coverage. Your phone routing determines when the call moves from the practice’s usual line to Ava. Start with the gap that appeared most often in your call logs and share the handover rules with your team. See [LaudLine for dental practices](/products/laudline) for availability in Australia, the United Kingdom and Ireland."
      }
    ],
    "seoDescription": "See how a dental AI receptionist can cover busy lines and after-hours calls, help book consultations and hand enquiries back to your front desk."
  },
  {
    "slug": "cliniko-appointment-booking-laudline",
    author: AUTHORS.kazi,
    "title": "Cliniko Appointment Booking with LaudLine: From Missed Call to Consultation",
    "seoTitle": "Cliniko Appointment Booking with LaudLine | Weblaud",
    "summary": "Follow a missed dental call from Ava’s greeting to a Cliniko booking. Includes a setup checklist and test cases for the front desk.",
    "relatedProduct": "laudline",
    "category": "Operations",
    "coverImage": {
      "file": "cliniko-booking.webp",
      "alt": "A dental reception coordinator working beside a desk telephone and appointment planner"
    },
    "directAnswer": "LaudLine’s AI receptionist, Ava, can check Cliniko availability and book eligible dental consultations directly into the practice diary. Your team defines which bookings are allowed and how Ava should hand over cases outside those rules.",
    "keyTakeaways": [
      "Test one location and one consultation type before opening up more of the diary.",
      "Check the appointment in Cliniko after each test call and make sure the caller heard a clear confirmation.",
      "Write a fallback for unavailable slots, unclear requests and calls that staff should handle."
    ],
    "content": [
      {
        "heading": "What does booking an appointment into Cliniko involve?",
        "text": "The integration turns a phone enquiry into an appointment in the practice diary. When a call is forwarded to Ava, the voice agent works out whether the caller is asking for a consultation that the practice has configured for booking. For an eligible request, Ava checks the diary, offers a suitable available slot, confirms the caller’s choice and books it in Cliniko. The team can review the call summary to understand the context behind the new booking.\n\nA useful test starts with the simplest path. Call your test number as an invented new patient asking about a first consultation. Choose an offered slot and write down the details you heard. In Cliniko, have a staff member check the location, appointment type, start time and any information the practice expects. Confirm that the slot is actually in the diary before marking the test as a success.",
        "image": {
          "file": "cliniko-booking-flow.webp",
          "alt": "A call is forwarded to Ava, who checks availability, confirms a slot and creates the consultation in Cliniko",
          "caption": "The consultation should appear in the diary after the caller accepts a slot."
        }
      },
      {
        "heading": "What should the practice configure first?",
        "text": "Choose one location and a single appointment type whose rules your team can explain on one sheet of paper. Record the appropriate practitioners, the usual duration, any advance notice required and whether new patients can book. Decide which appointment details Ava should repeat to confirm the booking. For a practice operating across time zones, test what the caller hears and what your team sees in each diary.\n\nGive staff a route for corrections. Pick the person who checks the first few bookings and the place where the team records exceptions. When staff spot a misleading appointment name or a slot that should never have been offered, update the underlying rule and repeat the test. Scaling to more appointment types is easier after the first rule set works reliably."
      },
      {
        "heading": "What if no appointment fits the caller’s request?",
        "text": "Plan for two common exceptions: there is no suitable available slot, or the caller needs something outside the approved appointment options. In either case, the caller should hear a clear next step and the team should receive enough context to continue the enquiry. Avoid promising a callback time your team cannot meet. If a diary connection is unavailable or a booking cannot be verified, the caller should get a fallback handover rather than a booking confirmation.\n\nHere is an illustrative test. A new caller wants a cosmetic consultation with a specific clinician next Monday, but that clinician has no eligible slot. Test the approved alternative path and confirm it produces the outcome your practice expects. Check the summary as well as the diary. A misleading summary can send staff looking for an appointment that was never made.",
        "image": {
          "file": "cliniko-booking-checks.webp",
          "alt": "Three Cliniko pilot checks: successful booking, no suitable slot and staff handover",
          "caption": "Illustrative test cases for your first appointment type."
        }
      },
      {
        "heading": "What should you check before going live?",
        "text": "Run test calls for a successful booking, a date the caller cannot make, an out-of-scope request and a caller who changes their mind before confirming. Where possible, have two team members try to take the same slot and check the result. Compare the spoken confirmation, the appointment record and the call summary. Ask the front desk to describe what they would do next without help from the person who configured the pilot.\n\nFor the first live week, sample the actual bookings and record corrections. Look for wrong locations, inappropriate appointment types, missing details and cases where a staff handover would have been more useful. Expand from one appointment type only once the team can recognise and handle those exceptions. The [guide to dental missed calls](/insights/ai-receptionist-dental-practices-missed-calls) can help you select the first window to cover."
      },
      {
        "heading": "Does LaudLine integrate with Cliniko and Dentally?",
        "text": "LaudLine supports direct bookings into Cliniko. Weblaud lists Dentally as early access, so confirm availability for your practice before using it to plan a rollout. If your practice is evaluating costs alongside integration, see [LaudLine pricing and plan considerations](/insights/ai-dental-receptionist-cost) and the [LaudLine product page](/products/laudline)."
      }
    ],
    "seoDescription": "Follow a missed dental call from Ava’s greeting to a Cliniko booking. Includes a setup checklist and test cases for the front desk."
  },
  {
    "slug": "ai-dental-receptionist-cost",
    author: AUTHORS.kazi,
    "title": "How Much Does an AI Dental Receptionist Cost? LaudLine Pricing Explained",
    "seoTitle": "AI Dental Receptionist Cost and LaudLine Pricing",
    "summary": "Compare LaudLine’s monthly price, onboarding, included minutes and overage in Australia, the UK and Ireland. See what to check before a pilot.",
    "relatedProduct": "laudline",
    "category": "Operations",
    "coverImage": {
      "file": "dental-receptionist-pricing.webp",
      "alt": "A calculator, telephone and planning paper on a dental reception desk"
    },
    "directAnswer": "LaudLine’s Dental Essentials plan is listed from A$549 in Australia, £279 in the United Kingdom and €329 in Ireland per month, plus one-time onboarding and applicable tax. Budget for the subscription, extra call minutes and any phone costs your practice incurs. Check current rates and pilot terms on the LaudLine product page before signing up.",
    "keyTakeaways": [
      "Compare recurring charges and your upfront budget separately.",
      "Estimate forwarded call minutes from phone logs, including after-hours calls you plan to cover.",
      "Check the pilot terms, included minutes, overage rate and number of practice locations before choosing a plan."
    ],
    "content": [
      {
        "heading": "How is LaudLine priced in Australia, the UK and Ireland?",
        "text": "Dental Essentials covers one practice and includes 600 minutes per month. The listed monthly rates are A$549 in Australia, £279 in the UK and €329 in Ireland. The listed one-time onboarding fees for Essentials are A$990, £499 and €599 respectively. Dental Pro covers up to three practice numbers and includes 1,500 minutes per month. Its listed monthly rates are A$990, £499 and €599, with one-time onboarding of A$1,490, £749 and €899 respectively.\n\nThe rates exclude applicable GST or VAT. The listed extra minute rates are A$0.39, £0.20 or €0.24. Prices and terms can change. Review the latest [LaudLine plans and pricing notes](/products/laudline#pricing) and confirm the applicable rate with the provider before making a decision."
      },
      {
        "heading": "What goes into the total cost?",
        "text": "For a month of service, start with the plan fee. Add the extra minutes above the allowance and any extra forwarding charges from your telephone provider. Include applicable tax in the cash budget. For the upfront estimate, include the onboarding fee and check when the first subscription payment is due. Calculate each in the currency and country where the practice is billed.\n\nFor example, consider a hypothetical Australian practice projecting 750 forwarded minutes per month on Essentials. With 600 included minutes, 150 minutes are over the allowance. At the listed overage rate of A$0.39, that adds A$58.50, for a recurring estimate of A$607.50 before GST and any phone charges. The A$990 onboarding fee is a separate upfront expense. This example uses the listed rates and assumed usage. Your actual bill depends on your plan and call volume.",
        "image": {
          "file": "dental-cost-components.webp",
          "alt": "The total cost comprises a recurring plan, any extra minutes, and separate one-time onboarding",
          "caption": "Budget for recurring fees, usage and onboarding on separate lines."
        }
      },
      {
        "heading": "How do you estimate call minutes before committing?",
        "text": "Use logs from representative weeks. Count calls in the windows you intend to forward, such as busy lines and lunch breaks. Use typical handled durations from comparable calls, then adjust based on the minutes reported in the pilot. Allow for a busier week and compare how the monthly cost changes between the two scenarios. If you expect some calls to remain with staff, estimate only the forwarded portion.\n\nA two-location practice should check each site rather than averaging early. One location may get most of the calls while the other needs coverage only after hours. Write down which numbers will be connected and who will review the summaries at each site. Compare the plan’s minute allowance, number of locations and staff access with that operating model."
      },
      {
        "heading": "What does the 14-day pilot include?",
        "text": "LaudLine describes a 14-day pilot that requires a card and charges onboarding at sign-up. The product page says the monthly fee is not charged if you cancel during the pilot. Read the current terms and ask about any charges that matter to your practice before starting. Set a reminder to review results and make the decision before your pilot ends.\n\nUse the pilot to test calls that end in a useful answer, a completed consultation booking and a human handover. Review the number of minutes used and the number of bookings staff had to correct. A practice that needs booking can follow the [Cliniko setup and testing guide](/insights/cliniko-appointment-booking-laudline)."
      },
      {
        "heading": "How can you tell whether the cost is justified?",
        "text": "Compare the recurring estimate with expenditure you can actually reduce and the contribution from additional attended appointments. List freed staff time separately so you can see what increased capacity is worth operationally. Record the setup cost when you estimate payback. The [AI receptionist ROI guide](/insights/ai-receptionist-roi) provides a worked example and pilot measurements you can adapt to your practice."
      }
    ],
    "seoDescription": "Compare LaudLine’s monthly price, onboarding, included minutes and overage in Australia, the UK and Ireland. See what to check before a pilot."
  },
  {
    "slug": "bangla-ai-customer-support-facebook-shops",
    author: AUTHORS.jubayed,
    "title": "Bangla AI Customer Support for Facebook Shops: A Guide to LaudeAI",
    "seoTitle": "Bangla AI Customer Support for Facebook Shops | LaudeAI",
    "summary": "Set up Bangla and Banglish support for a Bangladesh Facebook shop using your product catalogue, delivery rules and Telegram handovers.",
    "relatedProduct": "laudeai",
    "category": "AI & ML",
    "coverImage": {
      "file": "bangla-shop-support.webp",
      "alt": "A Bangladeshi online shop owner answering messages beside neatly folded textiles"
    },
    "directAnswer": "LaudeAI helps Facebook shops in Bangladesh answer customer questions in Bangla, Banglish or English. It can use the shop’s own product and delivery information to respond to routine Messenger enquiries and ask the owner for approval in Telegram when a decision involves a discount or refund.",
    "keyTakeaways": [
      "Prepare a product catalogue and written delivery rules before connecting a channel.",
      "Test Bangla script, Banglish and mixed language messages using questions your customers actually ask.",
      "Keep an owner or team member available to handle exceptions and approvals."
    ],
    "content": [
      {
        "heading": "Why do Bangla and Banglish both matter in shop support?",
        "text": "A customer might ask about the price in Bangla script, type their delivery question in Banglish and include the name of a product in English. A shop needs to understand the whole request and reply in the language the shopper uses. If the message is unclear, a short question about the exact product or location is usually more useful than guessing what the customer meant.\n\nConsider a hypothetical boutique receiving “এই শাড়িটার দাম কত?” followed by “Dhakar baire delivery koto?” The first question asks for the price of the sari. The second asks about delivery outside Dhaka. The support response should identify the sari before quoting its price and confirm the delivery area if several rates apply. Give your AI employee enough information to ask for the right detail when an order depends on it.",
        "image": {
          "file": "bangla-support-language.webp",
          "alt": "A Facebook shop conversation can move between Bangla script, Banglish and English",
          "caption": "Use real patterns from your inbox when you test language handling."
        }
      },
      {
        "heading": "What shop information does LaudeAI need?",
        "text": "Begin with the products that generate the most questions. List the product name, sizes or variants, price, stock and the policy that applies when an item is unavailable. Include any terms you use in your Facebook captions so a shopper’s shorthand can be matched to the right product. Record delivery areas, charges, payment options and the person who can resolve a return or exception.\n\nAssign someone to update the catalogue when a price or stock level changes. Use explicit instructions for uncertain cases. For example, if the shop charges different delivery rates by district and the request only says “outside Dhaka,” confirm the district before giving a quote. An answer based on a blank or outdated catalogue can create work for the very team it was meant to help.",
        "image": {
          "file": "bangla-support-setup.webp",
          "alt": "A Facebook shop prepares its catalogue, delivery policies and a person to handle exceptions",
          "caption": "Make the shop’s rules easy to find and keep them current."
        }
      },
      {
        "heading": "When should the owner take over?",
        "text": "Routine questions about price, size and delivery can often be answered from the catalogue. Exceptions need a clear owner. LaudeAI can pause a discount or refund request for approval in Telegram, and the owner can take over a conversation. Decide who checks approvals during a busy sale and what your team will tell the customer while a request is pending.\n\nStart with a supervised period and review actual replies. Look for cases where the assistant responded fluently but used the wrong product or policy. Save anonymised examples of mistakes and test them after making changes. Use the [Messenger orders and Telegram approvals guide](/insights/facebook-messenger-orders-telegram-approvals) to plan the next step once basic support is working."
      },
      {
        "heading": "How should you measure a first week of support?",
        "text": "Compare response time during the same coverage hours before and after launch. Sample replies against the catalogue and record how often staff corrected a price, delivery charge or variant. Count owner approvals and the time they take. Then check whether the number of routine questions the owner handles has fallen without increasing corrections or repeat messages.\n\nA small business may want to add channels after the first one is stable. Start with whichever inbox has the most repetitive questions and expand when your team can maintain the catalogue and manage handovers. That process will give you useful evidence about where AI support saves the most time."
      },
      {
        "heading": "Can a Bangladesh Facebook shop use LaudeAI without moving its inbox?",
        "text": "LaudeAI supports Facebook Messenger for customer chats and uses Telegram for owner control and approvals. A shop can start with its existing Facebook sales flow and configure the catalogue and rules it wants the AI employee to use. The [LaudeAI product page](/products/laudeai) lists available channels, languages and the current trial terms."
      }
    ],
    "seoDescription": "Set up Bangla and Banglish support for a Bangladesh Facebook shop using your product catalogue, delivery rules and Telegram handovers."
  },
  {
    "slug": "facebook-messenger-orders-telegram-approvals",
    author: AUTHORS.jubayed,
    "title": "How to Manage Facebook Messenger Orders with LaudeAI and Telegram Approvals",
    "seoTitle": "Facebook Messenger Orders and Telegram Approvals | LaudeAI",
    "summary": "Give your Bangladesh Facebook shop a clear order flow in Messenger. Collect order details, confirm with the owner and handle exceptions in Telegram.",
    "relatedProduct": "laudeai",
    "category": "Operations",
    "coverImage": {
      "file": "messenger-order-approvals.webp",
      "alt": "An online seller packing a parcel next to a phone at a small fulfilment desk"
    },
    "directAnswer": "LaudeAI can collect the customer’s name, phone number, delivery address and product in Facebook Messenger, then ask the shop owner to confirm the order in Telegram. Prices and delivery charges come from the shop’s catalogue. Sensitive actions such as discounts and refunds wait for owner approval.",
    "keyTakeaways": [
      "Define what a complete Messenger order contains and which details staff need to verify.",
      "Use Telegram to confirm complete orders and review exceptions before fulfilment.",
      "Test unavailable items, delivery changes and discount requests as well as a straightforward sale."
    ],
    "content": [
      {
        "heading": "How does a Messenger enquiry become an order?",
        "text": "Someone messages a shop about a product. The LaudeAI employee identifies the item and variant, answers from the shop’s catalogue and asks for the information needed to process the order. For a typical delivery, that means the customer’s name, phone number, address and chosen item. The owner then receives an order to review in Telegram.\n\nBefore connecting your shop, document what staff need for fulfilment. A clothing seller might need colour and size. A shop offering cash on delivery might need to confirm the delivery area before quoting the final charge. Make sure the catalogue represents those details in a way a shopper can verify. A clear recap of the item, variant and charges helps prevent rework when staff pack the parcel.",
        "image": {
          "file": "messenger-order-flow.webp",
          "alt": "A Messenger enquiry becomes an order after product selection, detail collection and owner confirmation in Telegram",
          "caption": "Collect the details in Messenger and send the complete order to the owner for confirmation."
        }
      },
      {
        "heading": "What should the owner check in Telegram?",
        "text": "Review the item, variant, price and delivery details against your shop’s current rules. A simple order should take little time to approve if the catalogue is current. If the customer asks for a discount, changes the address after quoting delivery or requests a refund, route the conversation to the person authorised to decide. Make the next action explicit so the customer and the packing team know whether the order is ready.\n\nConsider a hypothetical customer who selects a medium blue shirt and asks for free delivery outside Dhaka. The AI employee can collect the order details, look up the ordinary delivery charge and ask the owner whether to approve the exception. Keep the ordinary price visible in the conversation until the owner has decided. That avoids a promise the shop might later have to correct.",
        "image": {
          "file": "telegram-owner-approval.webp",
          "alt": "Routine orders go to the owner for confirmation, and discounts or refunds require an approval decision",
          "caption": "Your team sets who can approve exceptions and who handles the next step."
        }
      },
      {
        "heading": "What happens if a detail changes after confirmation?",
        "text": "Decide how staff handle changes after an order has been confirmed. An address change may alter the delivery charge, and a different item could have a different price or stock status. Have one place where staff check the final order before dispatch, and give the customer a recap of any updated terms. Record who made the change so staff know who to ask if the parcel details differ.\n\nAvoid collecting extra customer information that you do not need for the order. Run test conversations with invented details and make sure only the staff who need to fulfil orders or handle exceptions can see them. For guidance on preparing the underlying catalogue and language examples, see the [Bangla AI customer support guide](/insights/bangla-ai-customer-support-facebook-shops)."
      },
      {
        "heading": "What should you test before using the flow with shoppers?",
        "text": "Submit one complete order, one with a missing phone number, one for an unavailable item, and one with a request for a discount. Check how each conversation appears to the customer and what the owner receives in Telegram. Leave an approval pending to see whether the customer gets realistic expectations and the team knows who is responsible. Test a variant change before the parcel is prepared.\n\nDuring the pilot, measure how many Messenger orders reach the owner with enough information to fulfil, how often staff clarify details, and whether approval time changes. Record orders that are cancelled before dispatch separately from confirmed sales. Those metrics tell you whether the workflow is reducing manual work and giving customers a clearer experience."
      },
      {
        "heading": "Does LaudeAI approve discounts and refunds automatically?",
        "text": "LaudeAI can pause sensitive actions such as discounts and refunds for the owner’s approval in Telegram. The owner can take over a conversation when an exception needs judgment. See [LaudeAI for small businesses in Bangladesh](/products/laudeai) for the current capabilities and setup options."
      }
    ],
    "seoDescription": "Give your Bangladesh Facebook shop a clear order flow in Messenger. Collect order details, confirm with the owner and handle exceptions in Telegram."
  },
  {
    "slug": "ai-receptionist-roi",
    author: AUTHORS.sakib,
    "title": "AI Receptionist ROI: How to Cut Costs and Recover Revenue from Missed Calls",
    "seoTitle": "AI Receptionist ROI: Cost Savings and Recovered Revenue",
    "summary": "Calculate AI receptionist ROI using avoidable costs, additional attended appointments, monthly fees and onboarding. Includes a dental practice example.",
    "relatedProduct": "laudline",
    "category": "Operations",
    "coverImage": {
      "file": "ai-receptionist-roi.webp",
      "alt": "A dental practice manager reviewing a paper call tally beside a telephone and calculator"
    },
    "directAnswer": "An AI receptionist can improve ROI by reducing phone coverage costs you can actually avoid and turning some otherwise lost enquiries into paid work. Compare those gains with the monthly service cost and any upfront onboarding fee. For a dental practice, count additional attended appointments and their contribution after variable costs.",
    "keyTakeaways": [
      "A call answered is a useful activity measure. An additional attended appointment is an outcome you can value.",
      "Track staff time returned to the practice separately from cash expenses you actually reduce.",
      "Compare similar coverage windows and include onboarding when you calculate payback."
    ],
    "content": [
      {
        "heading": "Where does the extra revenue come from?",
        "text": "A caller who reaches voicemail when your team is busy may wait for a callback or try another practice. If a caller who would have gone elsewhere can speak to a receptionist, book and attend, that visit can add revenue. The same logic applies to other appointment businesses when an enquiry becomes an attended consultation or completed job.\n\nFollow the whole path: the call is answered, the enquiry qualifies for a booking, the appointment is booked and the person attends. Then compare the result with what would normally happen during the same time windows. If you previously recovered six of ten enquiries through a callback and now recover eight out of ten, the estimated increase is two for a comparable group. Count completed visits and account for any that would otherwise have filled the same slots.",
        "image": {
          "file": "roi-missed-call-funnel.webp",
          "alt": "The ROI funnel follows answered calls to bookings, attended visits and additional appointments",
          "caption": "Estimate additional attended appointments against a comparable baseline."
        }
      },
      {
        "heading": "Which front desk costs can go down?",
        "text": "Look for expenses you can change: paid overflow answering, coverage overtime or another variable phone expense that drops after the pilot. Check contracts and invoices to confirm the amount. If staff spend fewer hours on callbacks but remain on the same payroll, record the time as capacity returned to the practice. That time can help with patient check-in, follow-up or other work. Keep it separate from cash savings so the worksheet stays honest.\n\nInclude the costs of running the new service. These can include the monthly subscription, extra minutes, additional phone costs and recurring time you pay for to check or correct handovers. Record onboarding separately as an upfront spend. See the [LaudLine pricing guide](/insights/ai-dental-receptionist-cost) for the cost components to check."
      },
      {
        "heading": "How do you calculate monthly benefit, break-even and payback?",
        "text": "Write down five inputs: monthly avoidable cash costs, additional attended appointments, revenue per additional appointment, variable cost per appointment, and monthly receptionist costs. Subtract variable cost from appointment revenue to get contribution per additional visit. Monthly net benefit equals avoidable cash costs plus additional visit contribution minus monthly receptionist costs. Divide upfront costs by monthly net benefit to estimate payback if monthly benefit is positive.\n\nIn an illustrative example, assume six additional attended consultations per month at A$180 each with A$50 in variable cost per visit. That is A$1,080 in additional revenue and A$780 in contribution. Add A$250 in avoidable answering costs, then subtract A$650 in monthly receptionist costs. The resulting net benefit is A$380 per month. With an assumed A$1,000 upfront setup cost, payback is roughly 2.6 months at that pace. These amounts are hypothetical, before tax, and do not represent LaudLine pricing or a customer result.\n\nFor break-even, subtract avoidable costs from monthly service costs and divide the remainder by contribution per additional visit. Round up for whole visits and use zero if cash savings already cover the service. In the example, A$400 divided by A$130 means four additional attended visits cover monthly costs. If the practice instead adds two visits, monthly benefit is −A$140 and there is no payback at that rate.",
        "image": {
          "file": "roi-worked-example.webp",
          "alt": "Illustrative monthly result: A$780 appointment contribution plus A$250 savings minus A$650 service cost equals A$380 net benefit",
          "caption": "Illustrative figures only. The example estimates payback at about 2.6 months."
        }
      },
      {
        "heading": "How can you measure ROI in a pilot?",
        "text": "Use a representative baseline of missed calls, bookings, attendance and callback time. Decide in advance which busy hours or after-hours periods you will compare. During the pilot, review forwarded calls and handovers against the appointment diary and verify attendance after the visits take place. Log the phone minutes and what the service would cost at that usage level.\n\nCheck appointment contribution with the practice owner and compare one normal month with a weaker one. If you cannot reliably separate additional bookings from bookings staff would have recovered, use a low estimate and test how it affects payback. If the payback depends on more appointments than you have capacity to serve, revisit the operating assumptions before making a decision.",
        "image": {
          "file": "roi-pilot-checklist.webp",
          "alt": "Pilot measures include matched call windows, additional attended visits, cash costs and staff callback time",
          "caption": "Compare like-for-like coverage windows before and during the pilot."
        }
      },
      {
        "heading": "What if the biggest gain is quieter front desk work?",
        "text": "The pilot can still be worthwhile if it gives staff more time or makes the front desk easier to run. Use callback hours and staff feedback as operational measures, and make the decision with the true cash costs in view. If your initial goal is to keep a high-pressure lunch period covered, test that specific window. The [LaudLine missed-call guide](/insights/ai-receptionist-dental-practices-missed-calls) and [Cliniko booking guide](/insights/cliniko-appointment-booking-laudline) can help you choose and test the first workflow."
      }
    ],
    "seoDescription": "Calculate AI receptionist ROI using avoidable costs, additional attended appointments, monthly fees and onboarding. Includes a dental practice example."
  }
];
