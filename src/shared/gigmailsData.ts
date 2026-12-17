export function getToday(now = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Nairobi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(now));
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC+3 offset if Intl timeZone is unavailable
  }
  return new Date(now + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export function addNairobiDays(days: number, now = Date.now()): string {
  return getToday(now + days * 86400 * 1000);
}

export function formatNairobiTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Nairobi",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ts));
  } catch {
    return new Date(ts + 3 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16) + " EAT";
  }
}

export const TODAY = getToday();
export const ADM = "jobsimiyu8@gmail.com";
export const DOM = "@gigmails.com";
export const GIGMAILS_INBOX = "gigmails@gigmails.com";
export const BRAND_LOGO_URL = "/assets/aistudio/gigmails-logo-closer_b10b56a7.png";

// Single source of truth for limits, pricing, and retention durations
export const MAIL_RETENTION_DAYS = 30;
export const RETENTION_MS = MAIL_RETENTION_DAYS * 86400 * 1000;
export const TRASH_RETENTION_MS = RETENTION_MS;
export const SPAM_RETENTION_HOURS = 3;
export const SPAM_RETENTION_MS = SPAM_RETENTION_HOURS * 60 * 60 * 1000;

export const WORKER_PLAN_PRICE = 20;
export const WORKER_ANNUAL_PRICE = 3650;
export const BUSINESS_MONTHLY_PRICE = 299;
export const BUSINESS_ANNUAL_PRICE = 3588;
export const ACCESS_DURATION_MS = 12 * 60 * 60 * 1000; // 12 hours (KSh 20 Worker Plan)
export const SUBSCRIPTION_MONTH_MS = 30 * 86400 * 1000; // 30 days
export const SUBSCRIPTION_YEAR_MS = 365 * 86400 * 1000; // 1 year (per annum)

export const APPLY_WINDOW_HOURS = 24;
export const APPLY_BASE_LIMIT = 5;
export const APPLY_BOOST_PRICE = 50;
export const APPLY_BOOST_EXTRA = 10;

export const SAFETY_JOB_FEE_NOTICE =
  "Never pay money to get a job. Report anyone who asks for a fee.";

export type PlanTypeId =
  | "worker"
  | "worker_annual"
  | "business_monthly"
  | "business_annual"
  | "apply_boost";

export interface PaymentPlanSpec {
  id: PlanTypeId;
  planName: "Worker" | "Business" | "ApplyBoost";
  cycleLabel: string;
  amount: number;
  durationMs: number;
  title: string;
  desc: string;
}

export const PAYMENT_PLANS: Record<PlanTypeId, PaymentPlanSpec> = {
  worker: {
    id: "worker",
    planName: "Worker",
    cycleLabel: "12 hours",
    amount: WORKER_PLAN_PRICE,
    durationMs: ACCESS_DURATION_MS,
    title: `Worker Plan · KSh ${WORKER_PLAN_PRICE}`,
    desc: `General Worker Plan (KSh ${WORKER_PLAN_PRICE}): unlock replies to task owners and owner contacts for 12 hours.`,
  },
  worker_annual: {
    id: "worker_annual",
    planName: "Worker",
    cycleLabel: "Per annum (1 year)",
    amount: WORKER_ANNUAL_PRICE,
    durationMs: SUBSCRIPTION_YEAR_MS,
    title: `Worker Plan (Per Annum) · KSh ${WORKER_ANNUAL_PRICE.toLocaleString()}/yr`,
    desc: "Annual Worker Plan: full year access to reply to task owners and view contacts.",
  },
  business_monthly: {
    id: "business_monthly",
    planName: "Business",
    cycleLabel: "Monthly (30 days)",
    amount: BUSINESS_MONTHLY_PRICE,
    durationMs: SUBSCRIPTION_MONTH_MS,
    title: `Business Plan · KSh ${BUSINESS_MONTHLY_PRICE}/mo`,
    desc: "Go Premium: post general adverts as mails (other than gigs) publicly across categories.",
  },
  business_annual: {
    id: "business_annual",
    planName: "Business",
    cycleLabel: "Per annum (1 year)",
    amount: BUSINESS_ANNUAL_PRICE,
    durationMs: SUBSCRIPTION_YEAR_MS,
    title: `Business Plan (Per Annum) · KSh ${BUSINESS_ANNUAL_PRICE.toLocaleString()}/yr`,
    desc: `Annual Business Plan (12 months × KSh ${BUSINESS_MONTHLY_PRICE}): post general adverts as mails all year.`,
  },
  apply_boost: {
    id: "apply_boost",
    planName: "ApplyBoost",
    cycleLabel: `+${APPLY_BOOST_EXTRA} applies / ${APPLY_WINDOW_HOURS}h`,
    amount: APPLY_BOOST_PRICE,
    durationMs: APPLY_WINDOW_HOURS * 60 * 60 * 1000,
    title: `Apply Boost · KSh ${APPLY_BOOST_PRICE}`,
    desc: `Unlock +${APPLY_BOOST_EXTRA} extra gig applications for the current ${APPLY_WINDOW_HOURS}-hour window (M-Pesa manual approval).`,
  },
};

export type CatEntry = [string, string, number, string];

export const CATS: CatEntry[] = [
  ["Casino & Gaming Competitions", "🎰", 1800, "Game rules, fairness, customer service"],
  ["Marketplace", "🛒", 1200, "Honesty, product knowledge"],
  ["Ride", "🚗", 2000, "Licence, PSV insurance, safe driving"],
  ["Food Delivery", "🍔", 1100, "Speed, route knowledge"],
  ["Property Sale", "🏠", 5000, "Negotiation, document checks"],
  ["Property to Let", "🔑", 3000, "Viewings, tenant liaison"],
  ["Home Repairs", "🔧", 1800, "Handyman skills, tools"],
  ["Elderly Care", "🧓", 1800, "Patience, first aid"],
  ["Child Care", "🧸", 1500, "Safety, references"],
  ["Salesperson", "🛍️", 1000, "Persuasion, customer service"],
  ["Masonry", "🧱", 1800, "Block laying, plastering"],
  ["Security Guard", "🛡️", 1500, "PSRA licence, alertness"],
  ["Shop Attendant", "🏪", 1200, "Cash handling, stock"],
  ["Delivery", "📦", 1200, "Reliability, navigation"],
  ["Cleaning", "🧽", 1000, "Thoroughness, stamina"],
  ["Waiter and Waitress", "🍽️", 1100, "Service, memory"],
  ["Housekeeping", "🛏️", 1000, "Discretion, tidiness"],
  ["Gardening", "🌿", 1100, "Plant care, mowing"],
  ["Painting", "🎨", 1600, "Prep work, finishing"],
  ["Plumbing", "🚰", 2000, "Pipe fitting, diagnostics"],
  ["Electrical Work", "⚡", 2200, "Wiring, safety certification"],
  ["Construction", "🏗️", 1700, "Site safety, teamwork"],
  ["Mechanic", "🔩", 2000, "Diagnostics, tools"],
  ["Driving", "🚙", 1800, "Clean licence, local routes"],
  ["Personal Assistant", "🗂️", 1800, "Organisation, discretion"],
  ["Office Assistant", "🖇️", 1300, "Filing, Office tools"],
  ["Warehouse Worker", "🏭", 1200, "Lifting, inventory"],
  ["Farm Work", "🌾", 900, "Stamina, planting"],
  ["Laundry", "👕", 900, "Fabric care, speed"],
  ["Catering", "🍲", 1400, "Food hygiene, prep"],
  ["Marketing", "📣", 1500, "Promotion, social media"],
  ["Event Staffing", "🎪", 1500, "Presentation, crowd care"],
  ["Pet Care", "🐕", 1000, "Animal handling"],
  ["Moving and Relocation", "🚚", 1800, "Lifting, packing"],
  ["Digital Gigs", "💻", 2500, "Design, writing, coding"],
  ["Photography", "📷", 3000, "Camera, editing"],
  ["Tutoring", "📚", 1500, "Subject mastery, patience"],
  ["Other Gigs", "✨", 1200, "Anything useful"],
  ["Drivers", "🚌", 2000, "Valid driving licence, road safety, route knowledge"],
  ["Turn Boys", "🧰", 1000, "Loading, helping the driver, hard work"],
  ["Makanga", "🎫", 1200, "Fare collection, customer care, honesty (helps PSV drivers)"],
];

export const CAT2: [string, string, string][] = [
  ['1. Short-stay gigs (micro-gigs)', 'Small jobs that can take 1 minute to a few hours.', 'Queue standing:Stand in a queue for someone|Parcel pickup:Collect a parcel|Parcel delivery:Deliver a small package|Shopping pickup:Buy and deliver groceries|Document delivery:Deliver documents|House key delivery:Take keys to someone|Photo capture:Take a requested photograph|Video capture:Record a short video|Price checking:Check prices in a shop|Product verification:Confirm a product exists|Store visit:Visit a business and report|Form filling:Fill out a simple form|Printing:Print documents|Photocopying:Make document copies|Phone charging:Charge someone’s device|Waiting service:Wait for a service provider|Car washing:Wash a vehicle|Shoe cleaning:Clean shoes|Clothes ironing:Iron clothes|Quick cleaning:Clean a small area'],
  ['2. Digital and online gigs', '', 'Data entry:Enter information|Online research:Find requested information|Website testing:Test websites|App testing:Test mobile applications|Survey completion:Complete surveys|Transcription:Convert audio into text|Translation:Translate languages|Proofreading:Correct written documents|Typing:Type handwritten documents|PDF conversion:Convert files|Excel work:Prepare spreadsheets|PowerPoint creation:Create presentations|Email management:Organize emails|Virtual assistance:Handle remote administrative tasks|Internet research:Research specific topics|AI data labelling:Label images and text|Search evaluation:Evaluate search results|Content moderation:Review online content|Online tutoring:Teach online|Remote customer support:Answer customer enquiries'],
  ['3. Social media gigs', '', 'TikTok video creation:Create short videos|TikTok editing:Edit videos|Instagram posting:Publish content|Facebook page management:Manage pages|YouTube thumbnail design:Create thumbnails|YouTube video editing:Edit videos|Social media photography:Take promotional photos|Content writing:Write captions|Community management:Manage online communities|Influencer promotion:Promote products|Product reviews:Write honest product reviews|Live-stream assistance:Help manage livestreams|Hashtag research:Find relevant hashtags|Social media scheduling:Schedule posts|UGC creation:Create user-generated content'],
  ['4. Delivery and transportation gigs', '', 'Food delivery|Grocery delivery|Medicine delivery|Document delivery|Furniture delivery|Parcel delivery|Motorcycle courier|Bicycle courier|Car courier|Airport pickup|School pickup|Passenger transportation|Moving assistance|Furniture transportation|Shopping transportation|Laundry collection and delivery|Water delivery|Gas cylinder delivery|Flower delivery|Cake delivery'],
  ['5. Home and household gigs', '', 'House cleaning|Office cleaning|Window cleaning|Carpet cleaning|Sofa cleaning|Gardening|Lawn mowing|Tree trimming|Plumbing|Electrical repairs|Painting|Furniture assembly|Furniture moving|Door repairs|Lock repairs|Pest control|Pool cleaning|Laundry|Dishwashing|House sitting|Home organization|Interior decoration|Appliance installation|General handyman services'],
  ['6. Short-stay services (Airbnb-style)', 'Temporary services that people book for a specific period.', 'Rent a parking space|Rent a desk for two hours|Rent a meeting room|Rent a photography studio|Rent a kitchen|Rent a garden for an event|Rent a rooftop space|Rent a private office|Rent a gaming room|Rent a swimming pool|Rent a backyard|Rent a storage space|Rent a workshop|Rent a sound system|Rent a camera|Rent a projector|Rent a party tent|Rent event chairs|Rent camping equipment|Rent a sports facility'],
  ['7. Personal assistance gigs', '', 'Personal shopping|Grocery shopping|Elderly companionship|Babysitting|Pet sitting|Dog walking|House sitting|Personal assistant|Appointment booking|Travel booking assistance|Waiting for technicians|Collecting prescriptions|Organizing wardrobes|Event assistance|Personal errands|Gift shopping|Birthday planning|Personal fitness assistance|Moving assistance|Queue management'],
  ['8. Creative and entertainment gigs', '', 'Logo design|Poster design|Flyer design|Business card design|Illustration|Cartoon drawing|Animation|3D modelling|Music production|Songwriting|Voice-over recording|Podcast editing|Photography|Wedding photography|Event videography|Acting|Dancing|DJ services|Singing at events|Comedy performances|Costume design'],
  ['9. Education and knowledge gigs', '', 'Mathematics tutoring|English tutoring|Kiswahili tutoring|Science tutoring|Computer lessons|Coding lessons|Music lessons|Driving lessons|Exam preparation|Assignment formatting|Research assistance|Language lessons|Career coaching|Interview preparation|CV writing|Public speaking coaching|Business coaching|Professional training'],
  ['10. Professional and business gigs', '', 'Accounting|Bookkeeping|Tax preparation|Business registration assistance|Legal document preparation|Market research|Business plan writing|Financial analysis|Recruitment assistance|HR consulting|Sales representation|Lead generation|Customer acquisition|Business photography|Product cataloguing|Inventory counting|Mystery shopping|Secret customer service evaluation|Competitor research|Business consulting'],
  ['11. Marketing and sales gigs', '', 'Door-to-door marketing|Flyer distribution|Product demonstrations|Product sampling|Brand ambassador|Street marketing|Sales promotion|Cold calling|Lead collection|Customer registration|Market surveys|Event promotion|Affiliate marketing|WhatsApp marketing|Email marketing|SEO services|Advertising management|Sales agent|Commission-based selling'],
  ['12. Construction and skilled trades', '', 'Masonry|Bricklaying|Welding|Carpentry|Roofing|Tiling|Plumbing|Electrical installation|Painting|Ceiling installation|Aluminium fabrication|Glass installation|Metal fabrication|Concrete work|Flooring|Borehole maintenance|Solar installation|CCTV installation|Internet installation|Air conditioning repairs'],
  ['13. Beauty, fashion and wellness gigs', '', 'Haircut|Hair braiding|Hair styling|Makeup application|Manicure|Pedicure|Massage|Personal training|Yoga instruction|Fitness coaching|Tailoring|Clothes alteration|Fashion modelling|Fashion photography|Personal styling|Nail art|Barber services|Wedding makeup|Beauty consultation'],
  ['14. Events and hospitality gigs', '', 'Waiter for a day|Temporary bartender|Event usher|Event security|Event decorator|Wedding planner|Wedding assistant|Catering assistant|Temporary chef|Kitchen assistant|Event photographer|Event cleaner|Sound technician|Lighting technician|MC services|DJ services|Ticket checking|Registration desk assistant|Exhibition assistant|Conference assistant'],
  ['15. Agriculture and farming gigs', '', 'Farm labour|Planting|Harvesting|Weeding|Irrigation|Animal feeding|Poultry management|Milking|Livestock transportation|Farm photography|Produce collection|Farm inspection|Greenhouse maintenance|Fruit picking|Farm equipment operation|Agricultural product delivery|Beekeeping assistance|Landscaping'],
  ['16. Automotive gigs', '', 'Car washing|Car detailing|Tyre changing|Battery replacement|Vehicle inspection|Car polishing|Interior cleaning|Mechanic assistance|Motorcycle repair|Car towing|Fuel delivery|Vehicle photography|Car advertising|Parking assistance|Driver-for-hire|Car relocation|Number plate installation'],
  ['17. Pet and animal gigs', '', 'Dog walking|Dog grooming|Pet bathing|Pet feeding|Pet sitting|Pet transportation|Cat sitting|Pet photography|Aquarium cleaning|Pet training|Animal shelter assistance|Veterinary appointment transportation'],
  ['18. Errands and unusual gigs', 'People can earn money doing everyday things.', 'Stand in for someone at a queue|Accompany someone shopping|Test a restaurant|Visit a property|Check whether a shop is open|Take a photograph of a building|Count vehicles at a junction|Distribute business cards|Place posters on noticeboards with permission|Collect signatures for lawful petitions|Test a public Wi-Fi connection|Help someone move house|Find a lost item|Accompany someone to an appointment|Help someone assemble a new purchase|Organize a small birthday surprise|Deliver a forgotten item|Help someone navigate a government service|Conduct a neighbourhood survey|Help someone find a vacant rental property'],
  ['19. Technology and specialized gigs', '', 'Website development|Mobile application development|Software debugging|Database management|Cybersecurity consulting|Cloud administration|IT support|Computer repairs|Phone repairs|Data analysis|AI automation|AI prompt creation|AI model evaluation|Machine learning|API integration|Network installation|Server maintenance|Technical documentation|Software testing|Hardware installation'],
  ['20. Short-shift and temporary employment gigs', 'Slightly longer gigs, usually lasting several hours or days.', 'Shop attendant for a day|Cashier for a day|Receptionist for a day|Warehouse assistant|Stocktaking assistant|Supermarket packer|Temporary security guard|Temporary receptionist|Factory assistant|Temporary office assistant|Promotional sales representative|Temporary driver|Restaurant assistant|Hotel housekeeping|Exhibition staff|Seasonal agricultural worker|Temporary data collector|Temporary event staff'],
  ['21. Security and protection gigs', '', 'Licensed security guards|Event security personnel|Residential security|Commercial premises security|VIP protection by qualified professionals|Security supervisors|CCTV monitoring|Alarm system monitoring|Access control attendants|Gate attendants|Parking security|Crowd management|Fire safety attendants|Safety inspection|Security equipment installation|Security consultancy|Loss prevention services|Emergency safety assistance'],
  ['22. Tour guide and tourism gigs', '', 'City tour guides|Local neighbourhood guides|Cultural tour guides|Historical site guides|Wildlife safari guides|Nature trail guides|Hiking guides|Mountain climbing guides|Beach tour guides|Museum guides|Food tour guides|Photography tour guides|Shopping tour guides|Religious heritage tour guides|Adventure activity guides|Travel companions|Airport welcome assistance|Local travel planning|Translation for tourists|Tourist transportation'],
  ['23. Water supply gigs', '', 'Drinking water delivery|Bottled water supply|Water tanker delivery|Household water supply|Commercial water supply|Construction site water supply|Water dispenser installation|Water dispenser maintenance|Water tank cleaning|Water tank installation|Water pump installation|Water pump repair|Borehole drilling services|Borehole maintenance|Water purification|Water filtration installation|Water quality testing|Emergency water delivery|Water pipeline repair|Rainwater harvesting installation'],
  ['24. Internet and connectivity supply gigs', '', 'Home internet installation|Business internet installation|Wi-Fi installation|Wi-Fi hotspot provision|Temporary event internet supply|Mobile internet bundles supply|Fibre optic installation|Fibre optic repair|Router installation|Router configuration|Network troubleshooting|Network cable installation|Satellite internet installation|Internet speed testing|Network maintenance|Internet consultancy|Office network setup|Temporary internet access rental'],
  ['25. Household repair gigs', '', 'General household repairs|Door repairs|Window repairs|Roof repairs|Ceiling repairs|Floor repairs|Wall repairs|Cabinet repairs|Furniture repairs|Kitchen repairs|Bathroom repairs|Toilet repairs|Shower repairs|Tap repairs|Sink repairs|Curtain installation|Blinds installation|Shelving installation|Household painting|House waterproofing|Leaking roof repairs|Home renovation|Home maintenance'],
  ['26. Electronics and electrical repair gigs', '', 'Television repair|Radio repair|Speaker repair|Home theatre repair|Refrigerator repair|Freezer repair|Washing machine repair|Microwave repair|Electric cooker repair|Oven repair|Electric kettle repair|Blender repair|Iron repair|Fan repair|Air conditioner repair|Laptop repair|Desktop computer repair|Smartphone repair|Tablet repair|Printer repair|Gaming console repair|Electrical wiring|Socket replacement|Lighting installation|Solar electrical repairs|Electrical appliance installation'],
  ['27. Property and house fixtures repair gigs', '', 'Property maintenance|Landlord maintenance services|Tenant repair requests|Property inspection|House fixture installation|Door handle replacement|Door lock repair|Window lock repair|Glass replacement|Shower enclosure repair|Bathtub repair|Kitchen cabinet installation|Wardrobe installation|Drawer repairs|Staircase repairs|Handrail installation|Gate repairs|Garage door repairs|Fence repairs|Roofing fixture repairs|Bathroom fixture installation|Plumbing fixture replacement|Property renovation|Rental property preparation|Vacant house maintenance'],
  ['28. Traditional healing and alternative wellness gigs', 'Practitioners must comply with applicable health laws. No false medical claims or dangerous treatments.', 'Traditional herbal consultations|Traditional healing consultations|Herbal medicine preparation (lawful products)|Traditional massage|Traditional wellness guidance|Traditional birth support by qualified practitioners|Traditional bone-setting services, where legally permitted|Traditional nutrition guidance|Holistic wellness consultations|Cultural healing practices|Traditional wellness education|Herbal garden management|Traditional wellness product supply'],
  ['29. Medical and healthcare consultation gigs', 'Medical services must be provided by appropriately qualified and licensed professionals.', 'General medical consultation|Doctor consultation|Nursing consultation|Dental consultation|Eye care consultation|Pharmacy consultation|Nutrition consultation|Physiotherapy consultation|Mental health consultation|Psychological counselling|Occupational therapy|Speech therapy|Maternal health consultation|Child healthcare consultation|Elderly care consultation|First aid services|Home nursing|Medical laboratory sample collection|Medical appointment assistance|Home healthcare assistance|Telemedicine consultation'],
  ['30. Legal consultancy and professional legal gigs', '', 'Legal consultation|Lawyer consultation|Contract review|Business legal advisory|Property legal advisory|Land ownership advisory|Employment law consultation|Family law consultation|Immigration legal consultation|Intellectual property consultation|Company registration assistance|Legal document preparation|Affidavit preparation assistance|Legal research|Mediation services|Arbitration services|Estate planning|Notary services, where authorized|Legal representation by qualified advocates|Legal compliance consultancy'],
  ['31. Professional companionship gigs', 'Legitimate, non-sexual companionship and social assistance services. No sexual services, exploitation, coercion or trafficking.', 'Professional social companion|Event companion|Wedding guest companion|Travel companion|Elderly companionship|Hospital visit companion|Shopping companion|Walking companion|Dining companion|Museum visit companion|Tourist companionship|Language practice companion|Conversation companion|Study companion|Activity companion|Disability support companion|Social event companion|Appointment accompaniment'],
  ['32. Garbage collection and waste management gigs', 'Hazardous and medical waste must be handled by authorized providers.', 'Household garbage collection|Commercial waste collection|Office waste collection|Construction waste collection|Garden waste collection|Recycling collection|Plastic collection|Paper collection|Metal scrap collection|Electronic waste collection|Furniture disposal|Waste transportation|Garbage bin cleaning|Garbage bin supply|Septic tank cleaning|Drain cleaning|Waste sorting|Compost preparation|Recycling consultancy|Environmental cleanup|Illegal dumping reporting'],
  ['33. Gas suppliers and gas services gigs', 'Only authorized gas suppliers and qualified technicians should offer regulated gas services.', 'Domestic cooking gas delivery|LPG cylinder supply|Commercial gas supply|Restaurant gas supply|Gas cylinder exchange|Gas cylinder collection|Gas stove installation|Gas cooker repair|Gas leak inspection|Gas pipeline installation|Gas pipeline repair|Gas regulator replacement|Gas hose replacement|Gas safety inspection|Commercial kitchen gas maintenance|Gas equipment maintenance|Gas appliance installation'],
  ['34. Property, land and real estate gigs', '', 'House rental agent|Property viewing assistant|Land viewing assistant|Property photography|Property videography|Rental property inspection|Property management|Tenant sourcing|Landlord assistance|Property valuation|Property documentation assistance|Real estate consultancy|House staging|Property cleaning|Property caretaker|Garden maintenance|Building inspection|Vacant property supervision|Property advertising|Short-term accommodation management|Property maintenance coordination'],
  ['35. Other utility and essential supply gigs', '', 'Electricity supply and authorized connection services|Solar power supply|Battery supply|Firewood supply|Charcoal supply where legally permitted|Cooking gas supply|Drinking water supply|Ice supply|Food supply|Grocery supply|Building materials supply|Cement supply|Sand supply|Stones supply|Timber supply|Plumbing materials supply|Electrical materials supply|Internet bundles supply|Mobile airtime supply|Office stationery supply|Emergency household supplies'],
  ['36. Other professional and specialist gigs', '', 'Surveyor services|Architect consultations|Civil engineering consultations|Structural engineering consultations|Quantity surveying|Interior architecture|Environmental consultancy|Agricultural consultancy|Veterinary consultation|Financial consultancy|Investment research|Insurance consultancy|Human resource consultancy|Immigration consultancy|Educational consultancy|Career counselling|Scientific research assistance|Laboratory services|Translation and interpretation|Professional auditing'],
  ['37. International Remote Jobs', 'Work remotely for employers abroad without relocation or upfront placement fees.', 'Remote customer support:Handle global customer tickets|Remote virtual assistant:Manage international calendars and inbox|Remote software engineering:Build web and mobile software|Remote UI/UX design:Design digital products remotely|Remote QA testing:Test apps and software builds|Remote bookkeeping:Maintain international accounts|Remote data annotation:Train AI and review datasets|Remote sales SDR:Book international B2B demos|Remote tech support:Troubleshoot SaaS products'],
  ['38. Jobs Abroad', 'Lawful overseas contracts only. Employers and licensed agencies must never ask applicants for placement or visa fees.', 'Hospitality and hotel staff:Verified overseas hotel and dining roles|Caregiving and healthcare support:Licensed eldercare and clinical support abroad|Heavy truck and PSV driving:Valid commercial licence and international permit|Warehouse and logistics crew:Fulfilment and inventory roles abroad|Skilled trades and welding:Certified masonry, plumbing, electrical and welding|Agriculture and greenhouse workers:Seasonal farm and produce teams'],
  ['39. Online Writing Gigs', 'Paid writing, editing and content work from anywhere.', 'Blog and SEO articles:Research and write original web articles|Copywriting:Write landing pages and ad copy|Academic proofreading:Edit grammar, formatting and clarity|Technical writing:Write guides, SOPs and API docs|Scriptwriting:Write YouTube, TikTok and podcast scripts|Product descriptions:Write e-commerce catalogue copy|Grant and proposal writing:Draft structured funding proposals|Translation and localization:Translate Swahili and English content']
];

const CAT2_ICONS = ["⏱","💻","📱","🚚","🏠","🏨","🛎","🎨","🎓","💼","📣","🏗","💅","🎉","🌾","🚗","🐾","🧭","🛒","🔧","⌛","🛡","🗺","💧","🌐","🛠","🔌","🏘","🌿","🩺","⚖","🤝","♻","🔥","🏡","🔬","🌍","✈️","✍️"];
const CAT2_EXTRA: Record<string, [number, string]> = {
  "International Remote Jobs": [4500, "Fluent English, reliable internet, remote work tools"],
  "Jobs Abroad": [6500, "Valid passport, trade certification, lawful contract verification"],
  "Online Writing Gigs": [2200, "Research, clean grammar, original SEO and article writing"],
};
for (let i = 0; i < CAT2.length; i++) {
  const title = CAT2[i][0].replace(/^\d+\.\s*/, "");
  const extra = CAT2_EXTRA[title];
  CATS.push([
    title,
    CAT2_ICONS[i] || "✨",
    extra ? extra[0] : 1000 + ((i * 7) % 12) * 150,
    extra ? extra[1] : "Relevant skill, reliability"
  ]);
}

export const SPEC: Record<string, [string, string]> = {
  "Drivers": [
    "You drive a car, van, matatu or truck for the owner on the day. You follow the agreed route and look after the vehicle and the passengers or goods.",
    "You must hold a valid driving licence, drive safely and never drive tired or drunk. Arrive clean and well kempt, polite and on time."
  ],
  "Turn Boys": [
    "You help the driver of a matatu, bus or truck: loading and offloading, cleaning, checking the vehicle and guiding the driver when reversing.",
    "Be strong, honest and hardworking. Follow the driver’s instructions, stay safe, be clean and well kempt, polite and keep time."
  ],
  "Makanga": [
    "A makanga is a person who helps a PSV driver by collecting fares, calling out stops, helping passengers on and off, and keeping the vehicle in order.",
    "Be honest with the money, polite to passengers, clean and well kempt, and on time. Follow traffic rules and the driver’s instructions."
  ],
  "International Remote Jobs": [
    "Remote role with an international client or company. Legitimate employers interview you and never ask for registration or equipment deposit fees.",
    "Ensure stable internet, meet agreed time-zone hours, and use clear written communication."
  ],
  "Jobs Abroad": [
    "Overseas opportunity posted under strict GigMails safety rules. Never pay any agent or employer a visa, medical, registration or processing fee to be shortlisted.",
    "Verify employer licence and signed contract terms before travelling or sharing sensitive documents."
  ],
  "Online Writing Gigs": [
    "Remote writing or editing task paid per article, word count, or milestone via M-Pesa or agreed invoice.",
    "Submit original plagiarism-free work on schedule; never pay a 'writing test fee' or 'account activation fee'."
  ]
};

export const PROHT: [string, string][] = [
  ['Illegal drugs and substances', 'Drug dealing, trafficking and illegal substance distribution'],
  ['Criminal activities', 'Contract crimes, fraud and criminal operations'],
  ['Prostitution and sexual exploitation', 'Prostitution, trafficking and commercial sexual exploitation'],
  ['Killing and violence', 'Contract killing, murder, assault and paid violence'],
  ['Malicious hacking', 'Unauthorized account access, system intrusion and cyberattacks'],
  ['Terrorism', 'Terrorist recruitment, financing, planning and operations'],
  ['Theft', 'Stealing, shoplifting, burglary and robbery'],
  ['Human trafficking', 'Recruiting, transporting or exploiting people'],
  ['Weapons-related crime', 'Illegal weapons trading and violent misuse'],
  ['Fraud and scams', 'Identity theft, financial scams and impersonation'],
  ['Extortion', 'Blackmail, threats and coercion'],
  ['Child exploitation', 'Child abuse, grooming and exploitation'],
  ['Illegal surveillance', 'Stalking, spying and unauthorized tracking'],
  ['Forgery', 'Counterfeit documents, fake identities and forged certificates'],
  ['Money laundering', 'Hiding criminal proceeds and facilitating illegal transactions'],
  ['Illegal gambling', 'Unlawful betting operations and gambling fraud']
];

export const PROH = /drug deal|traffick|prostitut|escort service|sexual service|contract kill|hitman|murder|assault|hack into|hacking into|ddos|terror|steal|shoplift|burglar|robbery|illegal weapon|gun deal|scam|phishing|identity theft|impersonat|blackmail|extort|child abuse|grooming|stalk|spy on|forge|counterfeit|fake id|fake certificate|launder|illegal gambl/i;
export const REG = /doctor|nurse|nursing|medical|dental|pharmac|lawyer|advocate|legal|notary|lpg|gas cyl|security guard|herbal|traditional healing|casino|betting|gambl|lottery|jobs abroad|visa|overseas/i;
export const PRO = /medical|legal|plumbing|electric|construction|masonry|gas |mechanic|security|healing|architect|surveyor|engineering|veterinary|financial|audit|trades|drivers|makanga|jobs abroad/i;

export const FEE_SCAM_RE =
  /(?:registration|application|processing|visa|passport|clearance|training|onboarding|placement|agency|admin|administration|activation|account|verification|security|commitment|interview)\s+(?:fee|fees|deposit|deposits|charge|charges|payment)|(?:pay|send|deposit|transfer|mpesa|m-pesa)\s+(?:a\s+)?(?:fee|fees|deposit|ksh|kes|\d+)\s+(?:first|before|upfront|to apply|to book|to register|to qualify|for visa|for processing|for verification|for clearance|to unlock)|upfront\s+(?:fee|fees|payment|deposit|charge)|fee\s+required\s+to\s+apply|pay\s+to\s+(?:apply|get hired)/i;

export function hasUpfrontFeeScam(text: string): boolean {
  const s = (text || "").normalize("NFC").trim();
  if (!s) return false;
  return FEE_SCAM_RE.test(s);
}

export function normalizeCategoryName(cat: string): string {
  return (cat || "").normalize("NFC").trim().replace(/\s+/g, " ");
}

export function categoryMatchesExact(a: string, b: string): boolean {
  const na = normalizeCategoryName(a).toLowerCase();
  const nb = normalizeCategoryName(b).toLowerCase();
  return na.length > 0 && na === nb;
}

export function resolveExactCategory(
  input: string,
  approvedCustomTypes: readonly string[] = []
): string | null {
  const norm = normalizeCategoryName(input);
  if (!norm) return null;
  const lower = norm.toLowerCase();
  for (const c of CATS) {
    if (normalizeCategoryName(c[0]).toLowerCase() === lower) {
      return c[0];
    }
  }
  for (const custom of approvedCustomTypes) {
    const cNorm = normalizeCategoryName(custom);
    if (cNorm && cNorm.toLowerCase() === lower) {
      return cNorm;
    }
  }
  return null;
}

export const isPro = (g: { cat: string }) => PRO.test(g.cat);

export const LOCS: [string, string, string, string][] = [
  ["Kenya","Nairobi","Westlands","Parklands"],
  ["Kenya","Nairobi","Westlands","Kangemi"],
  ["Kenya","Nairobi","Nairobi CBD","River Road"],
  ["Kenya","Nairobi","Kilimani","Yaya"],
  ["Kenya","Nairobi","Ngara","Ngara East"],
  ["Kenya","Nairobi","Karen","Karen Hills"],
  ["Kenya","Nairobi","Langata","Nairobi West"],
  ["Kenya","Kiambu","Thika","Makongeni"],
  ["Kenya","Kiambu","Ruaka","Kigwaru"],
  ["Kenya","Mombasa","Nyali","Mkomani"],
  ["Kenya","Mombasa","Mombasa Island","Old Town"],
  ["Kenya","Nakuru","Nakuru Town","Milimani"],
  ["Kenya","Kisumu","Kisumu Town","Milimani"],
  ["Uganda","Kampala","Kampala","Kololo"],
  ["Tanzania","Dar es Salaam","Kinondoni","Mikocheni"]
];

export const ST = ["Submitted","Under Review","Shortlisted","Accepted","Confirmed","In Progress","Completed","Payment Pending","Paid"];

export const FOLD: [string, string, string][] = [
  ["compose","✏️","Compose"],
  ["inbox","📥","Inbox"],
  ["outbox","📤","Outbox"],
  ["starred","⭐","Starred"],
  ["snoozed","🕒","Snoozed"],
  ["scheduled","📅","Scheduled"],
  ["drafts","📝","Drafts"],
  ["all","🗂️","All Gigs"],
  ["spam","⚠️","Spam"],
  ["trash","🗑️","Trash"],
  ["sub","👑","Upgrade"]
];

export const LANGS: [string, string][] = [
  ["English","English"],
  ["Chinese","中文"],
  ["French","Français"],
  ["German","Deutsch"],
  ["Spanish","Español"],
  ["Swahili","Kiswahili"]
];

export const FLD: [string, string, string][] = [
  ["kind","Post type","k"],
  ["title","Gig title","t"],
  ["emp","Employer / business","t"],
  ["cat","Category","s"],
  ["total","Workers required","n"],
  ["pay","Wage (KSh)","n"],
  ["basis","Payment basis","b"],
  ["date","Work date","d"],
  ["st","Start hour (0–23)","n"],
  ["hrs","Duration (hrs)","n"],
  ["country","Country *","t"],
  ["county","County *","t"],
  ["town","Town *","t"],
  ["estate","Estate *","t"],
  ["loc","Street / landmark (optional)","t"],
  ["skills","Required skills","t"],
  ["exp","Experience","t"],
  ["docs","Documents required","t"],
  ["deadline","Application deadline","d"],
  ["terms","Payment terms","t"],
  ["contact","Contact details","t"],
  ["vis","Visibility","v"]
];

export interface GigRecord {
  id: string;
  cat: string;
  emp: string;
  title: string;
  desc: string;
  loc: string;
  country: string;
  county: string;
  town: string;
  estate: string;
  date: string;
  st: number;
  en: number;
  hrs: number;
  pay: number;
  basis: string;
  total: number;
  taken: number;
  skills: string;
  exp: string;
  docs: string;
  deadline: string;
  verified: boolean;
  rating: number;
  terms: string;
  contact: string;
  about: string;
  expect: string;
  sample: boolean;
  kind?: string;
  vis?: string;
  cancel?: number;
  ownerEmail?: string;
  recipientEmail?: string;
  scheduledAt?: number;
  publishStatus?: string;
  spamRouted?: boolean;
  replyToAddress?: string;
  hasUnreadReply?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export type GigUrgencyStatusId =
  | "open"
  | "closing_soon"
  | "starts_in"
  | "filled"
  | "expired"
  | "cancelled";

export interface GigUrgencyInfo {
  status: GigUrgencyStatusId;
  label: string;
  tone: "green" | "orange" | "navy" | "red" | "grey";
  isClosed: boolean;
  canApply: boolean;
  countdownText: string | null;
  needsLiveTick: boolean;
}

function parseNairobiDateStartMs(dateStr: string, hour: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return null;
  // Africa/Nairobi is fixed UTC+3
  return Date.UTC(y, mo - 1, d, hour - 3, 0, 0, 0);
}

export function formatShortCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remH = hrs % 24;
    return `${days}d ${remH}h`;
  }
  if (hrs >= 1) {
    return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function getGigUrgencyStatus(
  gig: Pick<GigRecord, "date" | "st" | "hrs" | "deadline" | "total" | "taken" | "cancel">,
  nowMs = Date.now(),
  remainOverride?: number,
  isRemoved = false
): GigUrgencyInfo {
  const remain =
    typeof remainOverride === "number"
      ? remainOverride
      : Math.max(0, Number(gig.total || 0) - Number(gig.taken || 0));

  if (isRemoved || Number(gig.cancel || 0) > 0) {
    return {
      status: "cancelled",
      label: "Cancelled",
      tone: "red",
      isClosed: true,
      canApply: false,
      countdownText: null,
      needsLiveTick: false,
    };
  }

  if (remain <= 0) {
    return {
      status: "filled",
      label: "Filled",
      tone: "red",
      isClosed: true,
      canApply: false,
      countdownText: null,
      needsLiveTick: false,
    };
  }

  const startMs = parseNairobiDateStartMs(gig.date, Number(gig.st || 0));
  const endMs = startMs !== null ? startMs + Math.max(1, Number(gig.hrs || 1)) * 3600_000 : null;
  const deadlineMs = parseNairobiDateStartMs(gig.deadline || gig.date, 23);
  const deadlineEndMs = deadlineMs !== null ? deadlineMs + 59 * 60_000 + 59_000 : null;
  const todayIso = getToday(nowMs);

  const isPast =
    (endMs !== null && nowMs >= endMs && (!deadlineEndMs || nowMs >= deadlineEndMs)) ||
    (gig.date < todayIso && (!gig.deadline || gig.deadline < todayIso));

  if (isPast) {
    return {
      status: "expired",
      label: "Expired",
      tone: "grey",
      isClosed: true,
      canApply: false,
      countdownText: null,
      needsLiveTick: false,
    };
  }

  const soonMs = 2 * 3600_000;
  const dayMs = 24 * 3600_000;
  if (startMs !== null && nowMs < startMs && startMs - nowMs <= soonMs) {
    const cd = formatShortCountdown(startMs - nowMs);
    return {
      status: "closing_soon",
      label: `Closing soon · ${cd}`,
      tone: "orange",
      isClosed: false,
      canApply: true,
      countdownText: cd,
      needsLiveTick: true,
    };
  }

  if (deadlineEndMs !== null && nowMs < deadlineEndMs && deadlineEndMs - nowMs <= soonMs) {
    const cd = formatShortCountdown(deadlineEndMs - nowMs);
    return {
      status: "closing_soon",
      label: `Closing soon · ${cd}`,
      tone: "orange",
      isClosed: false,
      canApply: true,
      countdownText: cd,
      needsLiveTick: true,
    };
  }

  if (remain === 1) {
    return {
      status: "closing_soon",
      label: "Closing soon · 1 spot left",
      tone: "orange",
      isClosed: false,
      canApply: true,
      countdownText: null,
      needsLiveTick: false,
    };
  }

  if (startMs !== null && nowMs < startMs && startMs - nowMs <= dayMs) {
    const cd = formatShortCountdown(startMs - nowMs);
    return {
      status: "starts_in",
      label: `Starts in ${cd}`,
      tone: "navy",
      isClosed: false,
      canApply: true,
      countdownText: cd,
      needsLiveTick: true,
    };
  }

  return {
    status: "open",
    label: "Open",
    tone: "green",
    isClosed: false,
    canApply: true,
    countdownText: null,
    needsLiveTick: false,
  };
}

export function getGigOwnerAddress(g: Pick<GigRecord, "emp" | "replyToAddress" | "ownerEmail">): string {
  if (g.replyToAddress) return g.replyToAddress;
  if (g.ownerEmail && g.ownerEmail !== "system@gigmails.com") return g.ownerEmail;
  const slug = (g.emp || "owner").toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "").slice(0, 24) || "owner";
  return `${slug}${DOM}`;
}

const NON_GIG_SPAM_RE = /win a free|lottery|jackpot|crypto giveaway|bitcoin doubler|forex signal|romance chat|dating match|unsubscribe newsletter|hot singles|free airtime|claim your prize|promo newsletter|gossip digest|click to claim|casino bonus/i;
const GIG_JOB_RE = /\b(gig|gigs|job|jobs|work|task|tasks|tasker|hire|hiring|apply|shift|wage|pay|paid|salary|ksh|kes|hour|hrs|daily|weekly|monthly|fixed|assist|assistant|attendant|clean|cleaner|cleaning|deliver|delivery|courier|driver|driving|makanga|turn boy|guard|security|repair|plumb|plumbing|electric|electrical|paint|painter|masonry|mechanic|cook|cater|catering|waiter|waitress|tutor|teach|care|nurse|medical|legal|farm|laundry|pet|dog|moving|relocat|design|write|writing|article|copywriting|blog|proofread|remote|abroad|code|coding|tech|data|research|marketing|sales|event|host|usher|dj|photo|video|salon|hair|tailor|shop|office|warehouse|service|errand|queue|pickup|install|supply|rent|booking|available|wanted|needed|required|staff|worker|helpers?)\b/i;

export function isGigOrJobRelated(text: string, cat = ""): boolean {
  const combined = `${cat} ${text}`.trim();
  if (!combined) return false;
  if (NON_GIG_SPAM_RE.test(text)) return false;
  if (GIG_JOB_RE.test(text)) return true;
  const cleanCat = normalizeCategoryName(cat);
  if (cleanCat && cleanCat !== "Other Gigs" && CATS.some((c) => normalizeCategoryName(c[0]).toLowerCase() === cleanCat.toLowerCase()) && text.trim().length >= 20) {
    return true;
  }
  return false;
}

export const hm = (h: number): string => {
  const hh = (h + 24) % 24;
  const x = hh % 12 || 12;
  return `${x}:00 ${hh < 12 ? "AM" : "PM"}`;
};

export const mon = (n: number): string => "KSh " + Number(n).toLocaleString();

export const fd = (d: string): string =>
  new Date(d + "T00:00").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });

export function hue(s: string): string {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 38%)`;
}

export function rng(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mk(
  id: string,
  ci: number,
  emp: string,
  title: string,
  desc: string,
  loc: string | [string, string, string, string],
  date: string,
  st: number,
  hrs: number,
  pay: number,
  total: number,
  taken: number,
  R: () => number
): GigRecord {
  const c = CATS[ci];
  const P: [string, string, string, string] = Array.isArray(loc)
    ? loc
    : ["Kenya", loc.split(", ")[1] || "Nairobi", loc.split(", ")[0], "Central"];
  return {
    id,
    cat: c[0],
    emp,
    title,
    desc,
    loc: `${P[3]}, ${P[2]}, ${P[1]}`,
    country: P[0],
    county: P[1],
    town: P[2],
    estate: P[3],
    date,
    st,
    en: (st + hrs) % 24,
    hrs,
    pay,
    basis: "fixed assignment",
    total,
    taken,
    skills: c[3],
    exp: R() > 0.5 ? "None" : "6 months",
    docs: "National ID",
    deadline: date,
    verified: R() > 0.3,
    rating: +(3.6 + R() * 1.4).toFixed(1),
    terms: "Paid within 48h of completion via M-Pesa.",
    contact:
      "07" +
      (10000000 + (Math.abs([...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) | 0, 7)) % 89999999)) +
      " · " +
      emp.toLowerCase().replace(/[^a-z]/g, "").slice(0, 12) +
      "@mail.test",
    about:
      ci === 0
        ? "This is a job at a licensed casino or a gaming competition (cards, board games or video-game tournaments). You may deal, referee, keep score or guide players. You do not gamble yourself."
        : "In simple words: " + emp + " needs a helper for " + c[0].replace(/ gigs$/i, "").toLowerCase() + ". " + desc,
    expect:
      ci === 0
        ? "You must be 18+ with ID, learn the game rules, stay fair and neutral, never place bets for yourself, and report any cheating. Only licensed, lawful venues and events may post these gigs."
        : "Arrive on time, follow instructions, be honest and polite, and stay for the whole shift. Helpful skills: " + c[3] + ".",
    sample: true
  };
}

export function seedGigs(now = Date.now()): GigRecord[] {
  const R = rng(7);
  const E = [
    "Savanna Logistics","Jambo Hardware","Mama Pima Kitchen","Rafiki Care","Safari Events",
    "Kenya Fresh Farms","BlueLine Movers","Pixel Studio","BrightMinds Tutors","Urban Homes",
    "SparkClean","PawPals","QuickDrop","TechPro","HomeFix","SecurePro","CarePlus"
  ];
  const d0 = addNairobiDays(0, now);
  const d1 = addNairobiDays(1, now);
  const initial: [string, number, string, string, string, string, string, number, number, number, number, number][] = [
    ["G-1001", 12, "Westlands Supermarket", "Shop attendant required", "Assist customers and manage shelves.", "Westlands, Nairobi", d0, 8, 9, 1200, 2, 0],
    ["G-1002", 9, "City Fashion Store", "Retail sales assistant", "Help customers with purchases.", "Nairobi CBD", d0, 10, 9, 1000, 1, 0],
    ["G-1003", 12, "Greenmart Stores", "Supermarket assistant", "Assist at checkout counters.", "Kilimani", d0, 9, 9, 1500, 2, 2],
    ["G-1004", 37, "Express Mini Mart", "Night shop attendant", "Night shift at Express Mini Mart.", "Ngara", d1, 18, 12, 1800, 3, 0]
  ];
  const g: GigRecord[] = initial.map((x) =>
    mk(x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7], x[8], x[9], x[10], x[11], R)
  );
  CATS.forEach((c, i) => {
    for (let k = 0; k < 3; k++) {
      const h = [6, 7, 8, 9, 10, 12, 18][Math.floor(R() * 7)];
      const hr = [4, 5, 6, 8, 9, 12][Math.floor(R() * 6)];
      const tot = 1 + Math.floor(R() * 6);
      const dayOffset = k === 2 && i % 7 === 0 ? -2 : (i + k) % 6;
      g.push(
        mk(
          "G-" + (2000 + i * 3 + k),
          i,
          E[Math.floor(R() * E.length)],
          ["Urgent ", "Reliable ", "Experienced "][k] + c[0].replace(/ gigs$/i, "").toLowerCase() + " help",
          "Short-term " + c[0].replace(/ gigs$/i, "").toLowerCase() + " assignment. " + c[3] + " preferred.",
          LOCS[Math.floor(R() * LOCS.length)],
          addNairobiDays(dayOffset, now),
          h,
          hr,
          Math.round((c[2] * (0.8 + R() * 0.5)) / 50) * 50,
          tot,
          Math.floor(R() * (tot + 1)),
          R
        )
      );
      if (k === 1 && i % 6 === 0) {
        const o = g[g.length - 1];
        o.kind = "offer";
        o.emp = ["Amina W.", "Brian O.", "Grace M.", "Kevin N.", "Faith A.", "Joseph K.", "Lucy T."][i % 7];
        o.title = "Available: " + o.title.replace(/^Reliable /, "");
        o.total = 1;
        o.taken = 0;
        o.about = "I am a tasker offering this service. Book me for " + o.cat.replace(/ gigs$/i, "").toLowerCase() + " work.";
        o.expect = "Please book early, share the exact place and tasks, and pay as agreed.";
      }
      if (k === 0 && i % 8 === 3) {
        const o = g[g.length - 1];
        o.kind = "wanted";
        o.emp = ["Peter M.", "Susan K.", "Dennis O.", "Mercy W."][i % 4];
        o.title = "Wanted: " + o.title.replace(/^Urgent /, "");
        o.total = 1;
        o.taken = 0;
        o.about = "I am looking for " + o.cat.replace(/ gigs$/i, "").toLowerCase() + " work at the price shown. I can start on the date shown.";
        o.expect = "Share the place, the tasks and the pay clearly. I will arrive clean and well kempt, polite and on time.";
      }
    }
  });
  g.forEach((o) => {
    const t = SPEC[o.cat];
    if (t && !o.kind) {
      o.about = t[0];
      o.expect = t[1];
    }
  });
  return g;
}
