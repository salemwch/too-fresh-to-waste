import type { Locale } from '@/i18n/config';

// Local SEO content for Tunisian city landing pages.
//
// These pages target the highest-intent queries we can realistically win:
// "anti gaspi Tunis", "panier surprise Sousse", "أكل رخيص صفاقس". Each city therefore
// carries genuinely distinct copy - real neighbourhoods, real local food
// culture, city-specific FAQs. Templated near-duplicates across cities are
// doorway pages, which Google demotes rather than ranks.
//
// Kept out of messages/*.json deliberately: this is long-form SEO body copy,
// not UI chrome, and shipping it through next-intl would push it into the
// client bundle of every marketing page.

export interface LocalizedText {
  en: string;
  fr: string;
  ar: string;
}

interface CityFaq {
  question: LocalizedText;
  answer: LocalizedText;
}

export interface CityContent {
  /** URL slug - must match the sitemap entry. */
  slug: string;
  name: LocalizedText;
  /** Governorate the city sits in, for LocalBusiness `addressRegion`. */
  region: LocalizedText;
  postalCode: string;
  coordinates: { lat: number; lng: number };
  /** Metres - feeds the `areaServed` GeoCircle in structured data. */
  serviceRadiusMeters: number;
  /** <title>. Front-loaded with the head term, city second. */
  metaTitle: LocalizedText;
  /** <meta description>. Written for click-through, not keyword stuffing. */
  metaDescription: LocalizedText;
  /** <h1>. */
  heading: LocalizedText;
  /** Opening paragraph - the answer-first block Google can lift for snippets. */
  intro: LocalizedText;
  /** Why food waste matters specifically here. Unique per city. */
  localContext: LocalizedText;
  /** Neighbourhoods / districts - the long-tail "anti gaspi [quartier]" surface. */
  /** Named in each locale: an Arabic reader gets المرسى, not "La Marsa". */
  neighborhoods: LocalizedText[];
  /** Local food culture hook - what a surprise bag actually contains here. */
  cuisine: LocalizedText;
  faqs: CityFaq[];
  /** Slugs of other cities, for contextual internal linking. */
  nearby: string[];
}

export const cities: readonly CityContent[] = [
  {
    slug: 'tunis',
    name: { en: 'Tunis', fr: 'Tunis', ar: 'تونس' },
    region: { en: 'Tunis', fr: 'Tunis', ar: 'تونس' },
    postalCode: '1000',
    coordinates: { lat: 36.8065, lng: 10.1815 },
    serviceRadiusMeters: 20000,
    metaTitle: {
      en: 'Anti-Waste Food in Tunis - Surprise Bags 40-90% Off',
      fr: 'Anti-Gaspi à Tunis - Paniers Surprise de -40% à -90%',
      ar: 'مكافحة هدر الطعام في تونس - سلال مفاجأة بخصم 40-90%',
    },
    metaDescription: {
      en: 'Rescue unsold food from bakeries, restaurants and grocers across Tunis for up to 90% less. Reserve a surprise bag in the Medina, Lac, Menzah or Marsa and collect it the same day.',
      fr: "Sauvez les invendus des boulangeries, restaurants et épiceries de Tunis jusqu'à -90%. Réservez un panier surprise à la Médina, au Lac, au Menzah ou à La Marsa et récupérez-le le jour même.",
      ar: 'أنقذ الطعام غير المباع من المخابز والمطاعم والبقالات في تونس بخصم يصل إلى 90%. احجز سلة مفاجأة واستلمها في نفس اليوم.',
    },
    heading: {
      en: 'Fight Food Waste in Tunis',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Tunis',
      ar: 'كافح هدر الطعام في تونس',
    },
    intro: {
      en: 'Every evening, bakeries along Avenue Habib Bourguiba, restaurants in the Medina and grocers in Lac 1 and Lac 2 close with perfectly good food unsold. Too Fresh To Waste lets you reserve that food as a surprise bag at up to 90% off and collect it before closing time.',
      fr: "Chaque soir, les boulangeries de l'Avenue Habib Bourguiba, les restaurants de la Médina et les épiceries du Lac 1 et Lac 2 ferment avec des invendus parfaitement consommables. Too Fresh To Waste vous permet de réserver ces produits sous forme de panier surprise jusqu'à -90% et de les récupérer avant la fermeture.",
      ar: 'كل مساء، تغلق المخابز والمطاعم والبقالات في تونس أبوابها ولديها طعام صالح تمامًا لم يُبع. يتيح لك Too Fresh To Waste حجز هذا الطعام كسلة مفاجأة بخصم يصل إلى 90%.',
    },
    localContext: {
      en: 'As the capital and the densest food-retail market in Tunisia, Greater Tunis generates more surplus per square kilometre than anywhere else in the country. The concentration of bakeries, patisseries and quick-service restaurants between the city centre, Bardo and the northern suburbs means a bag is usually available within a short walk of wherever you are.',
      fr: "Capitale et marché alimentaire le plus dense de Tunisie, le Grand Tunis génère davantage d'invendus au kilomètre carré que partout ailleurs dans le pays. La concentration de boulangeries, pâtisseries et restaurants rapides entre le centre-ville, le Bardo et les banlieues nord fait qu'un panier est généralement disponible à quelques minutes à pied.",
      ar: 'باعتبارها العاصمة وأكثر أسواق المواد الغذائية كثافة في تونس، تولد تونس الكبرى فائضًا غذائيًا أكبر من أي منطقة أخرى في البلاد.',
    },
    neighborhoods: [
      { en: 'Medina', fr: 'Médina', ar: 'المدينة العتيقة' },
      { en: 'Lac 1', fr: 'Lac 1', ar: 'البحيرة 1' },
      { en: 'Lac 2', fr: 'Lac 2', ar: 'البحيرة 2' },
      { en: 'Menzah', fr: 'Menzah', ar: 'المنزه' },
      { en: 'Manar', fr: 'Manar', ar: 'المنار' },
      { en: 'Bardo', fr: 'Le Bardo', ar: 'باردو' },
      { en: 'La Marsa', fr: 'La Marsa', ar: 'المرسى' },
      { en: 'Carthage', fr: 'Carthage', ar: 'قرطاج' },
      { en: 'Ariana', fr: 'Ariana', ar: 'أريانة' },
      { en: 'Ben Arous', fr: 'Ben Arous', ar: 'بن عروس' },
    ],
    cuisine: {
      en: 'Expect baguettes and mlawi from neighbourhood bakeries, briks and lablabi from small restaurants, French-style patisserie from the northern suburbs, and fresh produce from grocers near the central market.',
      fr: 'Attendez-vous à des baguettes et du mlawi des boulangeries de quartier, des briks et du lablabi des petits restaurants, de la pâtisserie française des banlieues nord, et des produits frais des épiceries près du marché central.',
      ar: 'توقع خبزًا طازجًا وملاوي من مخابز الحي، وبريك ولبلابي من المطاعم الصغيرة، وحلويات فرنسية من الضواحي الشمالية.',
    },
    faqs: [
      {
        question: {
          en: 'Which areas of Tunis have the most surprise bags?',
          fr: 'Quels quartiers de Tunis proposent le plus de paniers surprise ?',
          ar: 'ما هي مناطق تونس التي توفر أكبر عدد من السلال؟',
        },
        answer: {
          en: 'The city centre, Lac 1 and Lac 2, Menzah and La Marsa have the highest concentration of partner bakeries and restaurants. Availability is highest between 6pm and closing.',
          fr: 'Le centre-ville, le Lac 1 et Lac 2, le Menzah et La Marsa concentrent le plus de boulangeries et restaurants partenaires. La disponibilité est maximale entre 18h et la fermeture.',
          ar: 'يتركز أكبر عدد من المتاجر الشريكة في وسط المدينة والبحيرة والمنزه والمرسى.',
        },
      },
      {
        question: {
          en: 'How much does a surprise bag cost in Tunis?',
          fr: 'Combien coûte un panier surprise à Tunis ?',
          ar: 'كم تكلفة سلة المفاجأة في تونس؟',
        },
        answer: {
          en: 'Each shop sets its own price, always 40 to 90% below the value of the food inside. Bakery bags sit at the lower end; restaurant and grocery bags cost more but contain more.',
          fr: 'Chaque commerce fixe son prix, toujours de 40 à 90 % sous la valeur de ce que contient le panier. Les paniers boulangerie sont les moins chers ; les paniers restaurant et épicerie coûtent plus mais contiennent davantage.',
          ar: 'يحدّد كل متجر سعره، دائمًا بخصم من 40 إلى 90% من قيمة ما تحتويه السلة.',
        },
      },
    ],
    nearby: ['bizerte', 'nabeul', 'hammamet'],
  },
  {
    slug: 'sousse',
    name: { en: 'Sousse', fr: 'Sousse', ar: 'سوسة' },
    region: { en: 'Sousse', fr: 'Sousse', ar: 'سوسة' },
    postalCode: '4000',
    coordinates: { lat: 35.8288, lng: 10.6405 },
    serviceRadiusMeters: 15000,
    metaTitle: {
      en: 'Anti-Waste Food in Sousse - Save Surplus Meals Daily',
      fr: 'Anti-Gaspi à Sousse - Sauvez des Repas Chaque Jour',
      ar: 'مكافحة هدر الطعام في سوسة',
    },
    metaDescription: {
      en: 'Reserve discounted surprise bags from bakeries, hotels and restaurants across Sousse, Khezama and Port El Kantaoui. Good food saved, up to 90% off.',
      fr: "Réservez des paniers surprise à prix réduit auprès des boulangeries, hôtels et restaurants de Sousse, Khezama et Port El Kantaoui. Jusqu'à -90%.",
      ar: 'احجز سلال مفاجأة بأسعار مخفضة من المخابز والفنادق والمطاعم في سوسة.',
    },
    heading: {
      en: 'Fight Food Waste in Sousse',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Sousse',
      ar: 'كافح هدر الطعام في سوسة',
    },
    intro: {
      en: 'Sousse combines a year-round resident population with a heavy tourist season, and both produce surplus. Hotels along the corniche, bakeries in the Medina and restaurants in Khezama all finish the day with food that deserves better than a bin.',
      fr: "Sousse combine une population résidente à l'année et une forte saison touristique, et les deux génèrent des invendus. Les hôtels de la corniche, les boulangeries de la Médina et les restaurants de Khezama terminent tous la journée avec des produits qui méritent mieux que la poubelle.",
      ar: 'تجمع سوسة بين سكان دائمين وموسم سياحي كثيف، وكلاهما ينتج فائضًا غذائيًا يوميًا.',
    },
    localContext: {
      en: 'Tourism makes waste in Sousse strongly seasonal. Between June and September, hotel buffets and seafront restaurants generate large volumes of surplus in a short window - which is exactly when surprise bags are most abundant and cheapest.',
      fr: "Le tourisme rend le gaspillage à Sousse fortement saisonnier. Entre juin et septembre, les buffets d'hôtel et les restaurants du front de mer génèrent de gros volumes d'invendus sur une courte période - c'est précisément là que les paniers sont les plus nombreux et les moins chers.",
      ar: 'يجعل القطاع السياحي الهدر في سوسة موسميًا بشكل كبير، خاصة بين يونيو وسبتمبر.',
    },
    neighborhoods: [
      { en: 'Medina', fr: 'Médina', ar: 'المدينة العتيقة' },
      { en: 'Khezama', fr: 'Khezama', ar: 'خزامة' },
      { en: 'Port El Kantaoui', fr: 'Port El Kantaoui', ar: 'مرسى القنطاوي' },
      { en: 'Sahloul', fr: 'Sahloul', ar: 'سهلول' },
      { en: 'Hammam Sousse', fr: 'Hammam Sousse', ar: 'حمام سوسة' },
      { en: 'Kalaa Kebira', fr: 'Kalaa Kebira', ar: 'القلعة الكبرى' },
    ],
    cuisine: {
      en: 'Coastal Sousse leans seafood: grilled fish, seafood couscous and ojja from restaurants near the port, alongside classic bakery output and hotel patisserie.',
      fr: "Sousse la côtière privilégie les produits de la mer : poisson grillé, couscous au poisson et ojja des restaurants près du port, aux côtés de la production classique des boulangeries et de la pâtisserie d'hôtel.",
      ar: 'تميل سوسة الساحلية إلى المأكولات البحرية: السمك المشوي وكسكسي الحوت والعجة.',
    },
    faqs: [
      {
        question: {
          en: 'Are there surprise bags in Port El Kantaoui?',
          fr: 'Y a-t-il des paniers surprise à Port El Kantaoui ?',
          ar: 'هل تتوفر سلال مفاجأة في القنطاوي؟',
        },
        answer: {
          en: 'Yes. Port El Kantaoui has strong availability during the tourist season, mainly from hotels and marina restaurants. Availability drops in winter as venues reduce hours.',
          fr: 'Oui. Port El Kantaoui offre une bonne disponibilité pendant la saison touristique, principalement via les hôtels et les restaurants de la marina. La disponibilité baisse en hiver.',
          ar: 'نعم، خاصة خلال الموسم السياحي من الفنادق ومطاعم المرسى.',
        },
      },
    ],
    nearby: ['monastir', 'hammamet', 'sfax'],
  },
  {
    slug: 'sfax',
    name: { en: 'Sfax', fr: 'Sfax', ar: 'صفاقس' },
    region: { en: 'Sfax', fr: 'Sfax', ar: 'صفاقس' },
    postalCode: '3000',
    coordinates: { lat: 34.7406, lng: 10.7603 },
    serviceRadiusMeters: 15000,
    metaTitle: {
      en: 'Anti-Waste Food in Sfax - Rescue Surplus, Save Money',
      fr: 'Anti-Gaspi à Sfax - Sauvez les Invendus, Économisez',
      ar: 'مكافحة هدر الطعام في صفاقس',
    },
    metaDescription: {
      en: "Tunisia's second city wastes food at industrial scale. Reserve surprise bags from Sfax bakeries, restaurants and grocers at up to 90% off and collect the same day.",
      fr: "La deuxième ville de Tunisie gaspille à l'échelle industrielle. Réservez des paniers surprise auprès des boulangeries, restaurants et épiceries de Sfax jusqu'à -90%.",
      ar: 'احجز سلال مفاجأة من مخابز ومطاعم وبقالات صفاقس بخصم يصل إلى 90%.',
    },
    heading: {
      en: 'Fight Food Waste in Sfax',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Sfax',
      ar: 'كافح هدر الطعام في صفاقس',
    },
    intro: {
      en: "As Tunisia's second-largest city and its industrial and commercial engine, Sfax moves enormous volumes of food every day. A meaningful share never gets sold. Too Fresh To Waste turns that surplus into affordable surprise bags instead of landfill.",
      fr: "Deuxième ville de Tunisie et moteur industriel et commercial du pays, Sfax fait circuler d'énormes volumes de nourriture chaque jour. Une part significative n'est jamais vendue. Too Fresh To Waste transforme ces invendus en paniers surprise abordables plutôt qu'en déchets.",
      ar: 'بوصفها ثاني أكبر مدينة في تونس ومحركها الصناعي والتجاري، تتحرك في صفاقس كميات هائلة من الطعام يوميًا.',
    },
    localContext: {
      en: 'Sfax sits at the centre of Tunisia’s olive oil and seafood trade, and its wholesale markets set the rhythm of the city. Surplus here skews toward fresh produce and prepared food from the dense commercial districts around Bab Bhar and the port.',
      fr: "Sfax est au cœur du commerce tunisien de l'huile d'olive et des produits de la mer, et ses marchés de gros donnent le rythme de la ville. Les invendus penchent ici vers les produits frais et les plats préparés des quartiers commerçants denses autour de Bab Bhar et du port.",
      ar: 'تقع صفاقس في قلب تجارة زيت الزيتون والمأكولات البحرية في تونس.',
    },
    neighborhoods: [
      { en: 'Medina', fr: 'Médina', ar: 'المدينة العتيقة' },
      { en: 'Bab Bhar', fr: 'Bab Bhar', ar: 'باب بحر' },
      { en: 'Sakiet Ezzit', fr: 'Sakiet Ezzit', ar: 'ساقية الزيت' },
      { en: 'Sakiet Eddaier', fr: 'Sakiet Eddaier', ar: 'ساقية الدائر' },
      { en: 'Chihia', fr: 'Chihia', ar: 'الشيحية' },
      { en: 'El Ain', fr: 'El Ain', ar: 'العين' },
    ],
    cuisine: {
      en: 'Sfaxian food is distinctive: charmoula, kamounia, marqa and some of the best seafood on the coast, alongside the sesame-rich pastries the city is known for.',
      fr: 'La cuisine sfaxienne est distinctive : charmoula, kamounia, marqa et parmi les meilleurs produits de la mer de la côte, aux côtés des pâtisseries au sésame dont la ville est réputée.',
      ar: 'المطبخ الصفاقسي مميز: الشرمولة والكمونية والمرقة وأجود المأكولات البحرية.',
    },
    faqs: [
      {
        question: {
          en: 'Can restaurants in Sfax join Too Fresh To Waste?',
          fr: 'Les restaurants de Sfax peuvent-ils rejoindre Too Fresh To Waste ?',
          ar: 'هل يمكن لمطاعم صفاقس الانضمام؟',
        },
        answer: {
          en: 'Yes. Any bakery, restaurant, hotel or grocer in Sfax can register as a partner, list surplus as surprise bags and recover revenue on food that would otherwise be discarded.',
          fr: "Oui. Toute boulangerie, restaurant, hôtel ou épicerie de Sfax peut s'inscrire comme partenaire, proposer ses invendus en paniers surprise et récupérer du chiffre d'affaires sur des produits autrement jetés.",
          ar: 'نعم، يمكن لأي مخبز أو مطعم أو فندق أو بقالة التسجيل كشريك.',
        },
      },
    ],
    nearby: ['sousse', 'monastir', 'mahdia'],
  },
  {
    slug: 'monastir',
    name: { en: 'Monastir', fr: 'Monastir', ar: 'المنستير' },
    region: { en: 'Monastir', fr: 'Monastir', ar: 'المنستير' },
    postalCode: '5000',
    coordinates: { lat: 35.7643, lng: 10.8113 },
    serviceRadiusMeters: 12000,
    metaTitle: {
      en: 'Anti-Waste Food in Monastir - Surprise Bags Near You',
      fr: 'Anti-Gaspi à Monastir - Paniers Surprise Près de Chez Vous',
      ar: 'مكافحة هدر الطعام في المنستير',
    },
    metaDescription: {
      en: 'Save unsold food from Monastir bakeries, hotels and restaurants. Reserve a surprise bag near the marina, Skanes or the university district at up to 90% off.',
      fr: "Sauvez les invendus des boulangeries, hôtels et restaurants de Monastir. Réservez un panier près de la marina, à Skanès ou dans le quartier universitaire jusqu'à -90%.",
      ar: 'أنقذ الطعام غير المباع من مخابز وفنادق ومطاعم المنستير.',
    },
    heading: {
      en: 'Fight Food Waste in Monastir',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Monastir',
      ar: 'كافح هدر الطعام في المنستير',
    },
    intro: {
      en: 'Monastir pairs a large student population with a busy tourist coastline. Both mean predictable daily surplus - and both mean people who benefit from food at a third of the usual price.',
      fr: 'Monastir associe une importante population étudiante à un littoral touristique animé. Les deux génèrent des invendus quotidiens prévisibles - et les deux comptent des personnes pour qui la nourriture à un tiers du prix compte vraiment.',
      ar: 'تجمع المنستير بين عدد كبير من الطلاب وساحل سياحي نشط.',
    },
    localContext: {
      en: 'The university district creates steady demand for cheap, good food during term time, while Skanes hotels produce the bulk of the summer surplus. That split makes Monastir one of the most consistent cities for year-round availability.',
      fr: "Le quartier universitaire crée une demande constante de nourriture bon marché pendant l'année scolaire, tandis que les hôtels de Skanès produisent l'essentiel des invendus estivaux. Cette répartition fait de Monastir l'une des villes les plus régulières à l'année.",
      ar: 'يخلق الحي الجامعي طلبًا ثابتًا على الطعام الرخيص طوال السنة الدراسية.',
    },
    neighborhoods: [
      { en: 'Marina', fr: 'Marina', ar: 'المارينا' },
      { en: 'Skanes', fr: 'Skanès', ar: 'سقانص' },
      { en: 'Ksar Hellal', fr: 'Ksar Hellal', ar: 'قصر هلال' },
      { en: 'Sahline', fr: 'Sahline', ar: 'الساحلين' },
      { en: 'Jemmal', fr: 'Jemmal', ar: 'جمّال' },
      { en: 'Khniss', fr: 'Khniss', ar: 'خنيس' },
    ],
    cuisine: {
      en: 'Expect fresh seafood from the marina, traditional Sahel pastries, and student-priced sandwiches and pizza from the university quarter.',
      fr: 'Attendez-vous à des produits de la mer frais de la marina, des pâtisseries traditionnelles du Sahel, et des sandwichs et pizzas à prix étudiant du quartier universitaire.',
      ar: 'توقع مأكولات بحرية طازجة وحلويات ساحلية تقليدية.',
    },
    faqs: [
      {
        question: {
          en: 'Is Too Fresh To Waste good for students in Monastir?',
          fr: 'Too Fresh To Waste est-il adapté aux étudiants de Monastir ?',
          ar: 'هل التطبيق مناسب للطلاب؟',
        },
        answer: {
          en: 'It is one of the cheapest ways to eat well in the city. A surprise bag from a bakery or sandwich shop near campus typically costs less than a single takeaway meal.',
          fr: "C'est l'une des façons les moins chères de bien manger en ville. Un panier d'une boulangerie ou d'un snack près du campus coûte généralement moins qu'un seul repas à emporter.",
          ar: 'نعم، إنها من أرخص الطرق للأكل الجيد في المدينة.',
        },
      },
    ],
    nearby: ['sousse', 'mahdia', 'sfax', 'hammamet'],
  },
  {
    slug: 'mahdia',
    name: { en: 'Mahdia', fr: 'Mahdia', ar: 'المهدية' },
    region: { en: 'Mahdia', fr: 'Mahdia', ar: 'المهدية' },
    postalCode: '5100',
    coordinates: { lat: 35.5047, lng: 11.0622 },
    serviceRadiusMeters: 10000,
    metaTitle: {
      en: 'Anti-Waste Food in Mahdia - Surprise Bags Near You',
      fr: 'Anti-Gaspi à Mahdia - Paniers Surprise Près de Chez Vous',
      ar: 'مكافحة هدر الطعام في المهدية',
    },
    metaDescription: {
      en: 'Save unsold food in Mahdia, from the medina to the hotel zone. Reserve a surprise bag from a partner shop nearby at up to 90% off and collect it the same day.',
      fr: "Sauvez les invendus de Mahdia, de la médina à la zone touristique. Réservez un panier surprise chez un commerce partenaire près de chez vous jusqu'à -90%.",
      ar: 'أنقذ الطعام غير المباع في المهدية، من المدينة العتيقة إلى المنطقة السياحية، بخصم يصل إلى 90%.',
    },
    heading: {
      en: 'Fight Food Waste in Mahdia',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Mahdia',
      ar: 'كافح هدر الطعام في المهدية',
    },
    intro: {
      en: 'Mahdia lives from the sea and from summer visitors. A fishing port, an old town on its own peninsula and a hotel coast to the north each close the day with good food left over.',
      fr: "Mahdia vit de la mer et de ses visiteurs d'été. Un port de pêche, une vieille ville sur sa presqu'île et une côte hôtelière au nord finissent chaque journée avec de bons produits invendus.",
      ar: 'تعيش المهدية من البحر ومن زوّار الصيف. ميناء صيد ومدينة عتيقة على شبه جزيرتها وساحل فندقي في الشمال، وكلها تنهي يومها بطعام جيد لم يُبع.',
    },
    localContext: {
      en: 'The medina is entered through the Skifa el Kahla gate and runs out to Cap Afrique, where the Borj el Kebir fort stands. Bakeries and pastry shops line its streets, while the hotels of the tourist zone carry most of the summer surplus. Mahdia is one of the newest cities on Too Fresh To Waste, and you can already order there.',
      fr: "On entre dans la médina par la porte de Skifa el Kahla, et elle s'étire jusqu'au Cap Afrique, où se dresse le Borj el Kebir. Boulangeries et pâtisseries bordent ses rues, tandis que les hôtels de la zone touristique portent l'essentiel des invendus d'été. Mahdia est l'une des dernières villes arrivées sur Too Fresh To Waste, et on peut déjà y commander.",
      ar: 'يُدخل إلى المدينة العتيقة من باب السقيفة الكحلة، وتمتد حتى رأس إفريقيا حيث يقوم البرج الكبير. تصطف المخابز ومحلات الحلويات في أزقّتها، فيما تحمل فنادق المنطقة السياحية معظم فائض الصيف. المهدية من أحدث المدن على Too Fresh To Waste، ويمكنك الطلب فيها منذ الآن.',
    },
    neighborhoods: [
      { en: 'Medina', fr: 'Médina', ar: 'المدينة العتيقة' },
      { en: 'Port', fr: 'Port de pêche', ar: 'الميناء' },
      { en: 'Hiboun', fr: 'Hiboun', ar: 'هيبون' },
      { en: 'Tourist zone', fr: 'Zone touristique', ar: 'المنطقة السياحية' },
      { en: 'Rejiche', fr: 'Rejiche', ar: 'رجيش' },
    ],
    cuisine: {
      en: 'Expect fresh fish and seafood from the port, bread and pastries from the medina bakeries, and hotel buffet surplus in summer.',
      fr: "Attendez-vous à du poisson et des fruits de mer frais du port, du pain et des pâtisseries des boulangeries de la médina, et aux invendus des buffets d'hôtel en été.",
      ar: 'توقّع أسماكًا ومأكولات بحرية طازجة من الميناء، وخبزًا وحلويات من مخابز المدينة العتيقة، وفائض بوفيهات الفنادق صيفًا.',
    },
    faqs: [
      {
        question: {
          en: 'Can I already order in Mahdia?',
          fr: 'Peut-on déjà commander à Mahdia ?',
          ar: 'هل يمكنني الطلب في المهدية الآن؟',
        },
        answer: {
          en: 'Yes. Open the app and set your location to Mahdia: the partner shops near you show their surprise bags, and you reserve one and collect it the same day.',
          fr: "Oui. Ouvrez l'application et choisissez Mahdia comme position : les commerces partenaires proches affichent leurs paniers surprise, que vous réservez et récupérez le jour même.",
          ar: 'نعم. افتح التطبيق واختر المهدية كموقعك: تعرض المتاجر الشريكة القريبة أكياسها المفاجئة، فتحجز كيسًا وتستلمه في اليوم نفسه.',
        },
      },
    ],
    nearby: ['monastir', 'sousse', 'sfax'],
  },
  {
    slug: 'hammamet',
    name: { en: 'Hammamet', fr: 'Hammamet', ar: 'الحمامات' },
    region: { en: 'Nabeul', fr: 'Nabeul', ar: 'نابل' },
    postalCode: '8050',
    coordinates: { lat: 36.4, lng: 10.6167 },
    serviceRadiusMeters: 12000,
    metaTitle: {
      en: 'Anti-Waste Food in Hammamet - Hotel & Bakery Surplus',
      fr: 'Anti-Gaspi à Hammamet - Invendus Hôtels & Boulangeries',
      ar: 'مكافحة هدر الطعام في الحمامات',
    },
    metaDescription: {
      en: "Hammamet's hotels and restaurants produce Tunisia's most seasonal food surplus. Reserve a surprise bag in Yasmine Hammamet or the old town at up to 90% off.",
      fr: "Les hôtels et restaurants d'Hammamet génèrent les invendus les plus saisonniers de Tunisie. Réservez un panier à Yasmine Hammamet ou en centre-ville jusqu'à -90%.",
      ar: 'تنتج فنادق ومطاعم الحمامات فائضًا موسميًا كبيرًا.',
    },
    heading: {
      en: 'Fight Food Waste in Hammamet',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Hammamet',
      ar: 'كافح هدر الطعام في الحمامات',
    },
    intro: {
      en: 'Hammamet lives on tourism, and tourism produces buffets. Hotel kitchens in Yasmine Hammamet and restaurants around the medina finish every service with quality food that has nowhere to go - until now.',
      fr: "Hammamet vit du tourisme, et le tourisme produit des buffets. Les cuisines d'hôtel de Yasmine Hammamet et les restaurants autour de la médina terminent chaque service avec des produits de qualité qui n'ont nulle part où aller - jusqu'à présent.",
      ar: 'تعيش الحمامات على السياحة، والسياحة تنتج بوفيهات ضخمة.',
    },
    localContext: {
      en: 'Availability in Hammamet swings hard with the season. Peak summer brings the widest choice and the deepest discounts as hotels clear buffets nightly; winter shifts the supply toward year-round bakeries and local restaurants in the old town.',
      fr: "La disponibilité à Hammamet varie fortement avec la saison. Le pic estival offre le plus grand choix et les remises les plus importantes, les hôtels vidant leurs buffets chaque soir ; l'hiver déplace l'offre vers les boulangeries à l'année et les restaurants locaux de la vieille ville.",
      ar: 'تتفاوت الوفرة في الحمامات بشدة حسب الموسم.',
    },
    neighborhoods: [
      { en: 'Yasmine Hammamet', fr: 'Yasmine Hammamet', ar: 'ياسمين الحمامات' },
      { en: 'Medina', fr: 'Médina', ar: 'المدينة العتيقة' },
      { en: 'Hammamet Sud', fr: 'Hammamet Sud', ar: 'الحمامات الجنوبية' },
      { en: 'Nabeul Road', fr: 'Route de Nabeul', ar: 'طريق نابل' },
      { en: 'Bir Bouregba', fr: 'Bir Bouregba', ar: 'بئر بورقبة' },
    ],
    cuisine: {
      en: 'Hotel buffet surplus means variety: grilled meats, salads, pastries and international dishes, alongside Cap Bon citrus and local bakery goods.',
      fr: "Les invendus de buffets d'hôtel signifient de la variété : grillades, salades, pâtisseries et plats internationaux, aux côtés des agrumes du Cap Bon et des produits de boulangerie locaux.",
      ar: 'تعني فوائض بوفيه الفنادق تنوعًا كبيرًا في الأطباق.',
    },
    faqs: [
      {
        question: {
          en: 'When is the best time to find bags in Hammamet?',
          fr: 'Quel est le meilleur moment pour trouver des paniers à Hammamet ?',
          ar: 'ما هو أفضل وقت لإيجاد السلال؟',
        },
        answer: {
          en: 'June to September offers the widest choice as hotels clear buffets each evening. Outside the season, bakeries and local restaurants still list daily, typically after 6pm.',
          fr: 'De juin à septembre, le choix est le plus large car les hôtels vident leurs buffets chaque soir. Hors saison, les boulangeries et restaurants locaux publient quand même quotidiennement, généralement après 18h.',
          ar: 'من يونيو إلى سبتمبر يكون الاختيار أوسع ما يكون.',
        },
      },
    ],
    nearby: ['nabeul', 'tunis', 'sousse'],
  },
  {
    slug: 'bizerte',
    name: { en: 'Bizerte', fr: 'Bizerte', ar: 'بنزرت' },
    region: { en: 'Bizerte', fr: 'Bizerte', ar: 'بنزرت' },
    postalCode: '7000',
    coordinates: { lat: 37.2744, lng: 9.8739 },
    serviceRadiusMeters: 12000,
    metaTitle: {
      en: 'Anti-Waste Food in Bizerte - Save Surplus from Local Shops',
      fr: 'Anti-Gaspi à Bizerte - Sauvez les Invendus Locaux',
      ar: 'مكافحة هدر الطعام في بنزرت',
    },
    metaDescription: {
      en: "Northern Tunisia's port city throws away good food every day. Reserve surprise bags from Bizerte bakeries, fishmongers and restaurants at up to 90% off.",
      fr: "La ville portuaire du nord de la Tunisie jette de la bonne nourriture chaque jour. Réservez des paniers auprès des boulangeries, poissonneries et restaurants de Bizerte jusqu'à -90%.",
      ar: 'احجز سلال مفاجأة من مخابز ومطاعم بنزرت بخصم يصل إلى 90%.',
    },
    heading: {
      en: 'Fight Food Waste in Bizerte',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Bizerte',
      ar: 'كافح هدر الطعام في بنزرت',
    },
    intro: {
      en: "Bizerte's old port and fish market run on fresh stock that has to move the same day. What does not sell is still perfectly good - and now it can reach a table instead of a bin.",
      fr: "Le vieux port et le marché aux poissons de Bizerte fonctionnent avec des produits frais qui doivent partir le jour même. Ce qui ne se vend pas reste parfaitement bon - et peut désormais atteindre une table plutôt qu'une poubelle.",
      ar: 'يعمل ميناء بنزرت القديم وسوق السمك بمنتجات طازجة يجب بيعها في نفس اليوم.',
    },
    localContext: {
      en: 'Fresh fish and produce dominate the waste profile in Bizerte, because both are stocked daily and neither keeps. That makes early-evening collection especially valuable here - the discount is steepest right before close.',
      fr: 'Le poisson frais et les produits maraîchers dominent le profil du gaspillage à Bizerte, car les deux sont approvisionnés quotidiennement et aucun ne se conserve. La collecte en début de soirée y est donc particulièrement intéressante - la remise est maximale juste avant la fermeture.',
      ar: 'يهيمن السمك الطازج والخضروات على نمط الهدر في بنزرت.',
    },
    neighborhoods: [
      { en: 'Vieux Port', fr: 'Vieux Port', ar: 'الميناء القديم' },
      { en: 'Corniche', fr: 'Corniche', ar: 'الكورنيش' },
      { en: 'Zarzouna', fr: 'Zarzouna', ar: 'زرزونة' },
      { en: 'Menzel Bourguiba', fr: 'Menzel Bourguiba', ar: 'منزل بورقيبة' },
      { en: 'Ras Jebel', fr: 'Ras Jebel', ar: 'رأس الجبل' },
    ],
    cuisine: {
      en: 'Bizerte means fish: grilled sardines, seafood couscous and the day’s catch, alongside northern bakery staples and Mateur-region produce.',
      fr: "Bizerte, c'est le poisson : sardines grillées, couscous aux fruits de mer et la pêche du jour, aux côtés des classiques de boulangerie du nord et des produits de la région de Mateur.",
      ar: 'بنزرت تعني السمك: السردين المشوي وكسكسي المأكولات البحرية.',
    },
    faqs: [
      {
        question: {
          en: 'Is seafood safe to buy as a surprise bag?',
          fr: 'Les produits de la mer sont-ils sûrs en panier surprise ?',
          ar: 'هل المأكولات البحرية آمنة في سلة المفاجأة؟',
        },
        answer: {
          en: 'Yes. Partners may only list food that is still within its safe consumption window and stored correctly. Seafood bags are collected the same day they are caught and listed.',
          fr: 'Oui. Les partenaires ne peuvent proposer que des produits encore dans leur fenêtre de consommation sûre et correctement conservés. Les paniers de produits de la mer sont récupérés le jour même.',
          ar: 'نعم، لا يجوز للشركاء عرض إلا الطعام الصالح للاستهلاك والمحفوظ بشكل صحيح.',
        },
      },
    ],
    nearby: ['tunis', 'nabeul'],
  },
  {
    slug: 'nabeul',
    name: { en: 'Nabeul', fr: 'Nabeul', ar: 'نابل' },
    region: { en: 'Nabeul', fr: 'Nabeul', ar: 'نابل' },
    postalCode: '8000',
    coordinates: { lat: 36.4561, lng: 10.7376 },
    serviceRadiusMeters: 12000,
    metaTitle: {
      en: 'Anti-Waste Food in Nabeul - Cap Bon Surplus Rescued',
      fr: 'Anti-Gaspi à Nabeul - Les Invendus du Cap Bon Sauvés',
      ar: 'مكافحة هدر الطعام في نابل',
    },
    metaDescription: {
      en: "Nabeul sits in Tunisia's richest agricultural region, and produce surplus is a daily fact. Reserve surprise bags from local grocers, bakeries and restaurants at up to 90% off.",
      fr: "Nabeul est au cœur du Cap Bon, la région agricole la plus riche de Tunisie. Réservez des paniers surprise auprès des épiceries et boulangeries locales jusqu'à -90%.",
      ar: 'تقع نابل في أغنى منطقة زراعية في تونس، والفائض يومي.',
    },
    heading: {
      en: 'Fight Food Waste in Nabeul',
      fr: 'Luttez Contre le Gaspillage Alimentaire à Nabeul',
      ar: 'كافح هدر الطعام في نابل',
    },
    intro: {
      en: 'Nabeul is the heart of Cap Bon, where Tunisia grows its citrus, tomatoes and peppers. Abundance has a cost: produce that never reaches a buyer. Too Fresh To Waste redirects it to people who want it.',
      fr: "Nabeul est le cœur du Cap Bon, où la Tunisie cultive ses agrumes, tomates et piments. L'abondance a un coût : des produits qui ne trouvent jamais d'acheteur. Too Fresh To Waste les redirige vers ceux qui en veulent.",
      ar: 'نابل هي قلب الوطن القبلي، حيث تزرع تونس الحمضيات والطماطم والفلفل.',
    },
    localContext: {
      en: 'Agricultural surplus behaves differently from restaurant surplus: it arrives in volume, seasonally, and it is mostly raw ingredients rather than prepared meals. Nabeul bags therefore skew toward fruit, vegetables and preserves - excellent value if you cook.',
      fr: 'Les invendus agricoles se comportent différemment des invendus de restaurant : ils arrivent en volume, de manière saisonnière, et ce sont surtout des ingrédients bruts plutôt que des plats préparés. Les paniers de Nabeul penchent donc vers les fruits, légumes et conserves - excellent rapport qualité-prix si vous cuisinez.',
      ar: 'يختلف الفائض الزراعي عن فائض المطاعم: يأتي بكميات كبيرة وموسمية.',
    },
    neighborhoods: [
      { en: 'Centre Ville', fr: 'Centre-ville', ar: 'وسط المدينة' },
      { en: 'Dar Chaabane', fr: 'Dar Chaabane', ar: 'دار شعبان' },
      { en: 'Beni Khiar', fr: 'Beni Khiar', ar: 'بني خيار' },
      { en: 'Korba', fr: 'Korba', ar: 'قربة' },
      { en: 'Kelibia', fr: 'Kélibia', ar: 'قليبية' },
      { en: 'Menzel Temime', fr: 'Menzel Temime', ar: 'منزل تميم' },
    ],
    cuisine: {
      en: 'Cap Bon produce dominates: citrus, tomatoes, peppers and harissa, plus the ceramics-quarter bakeries and grilled-fish restaurants along the coast.',
      fr: 'Les produits du Cap Bon dominent : agrumes, tomates, piments et harissa, ainsi que les boulangeries du quartier des céramistes et les restaurants de poisson grillé le long de la côte.',
      ar: 'تهيمن منتجات الوطن القبلي: الحمضيات والطماطم والفلفل والهريسة.',
    },
    faqs: [
      {
        question: {
          en: 'What is usually inside a Nabeul surprise bag?',
          fr: 'Que contient généralement un panier surprise à Nabeul ?',
          ar: 'ماذا تحتوي سلة المفاجأة في نابل عادة؟',
        },
        answer: {
          en: 'More raw produce than in other cities - seasonal fruit and vegetables from Cap Bon farms and grocers, plus bakery items. Contents vary by partner and by season.',
          fr: "Davantage de produits bruts que dans d'autres villes - fruits et légumes de saison des fermes et épiceries du Cap Bon, plus des produits de boulangerie. Le contenu varie selon le partenaire et la saison.",
          ar: 'منتجات طازجة أكثر من المدن الأخرى - فواكه وخضروات موسمية.',
        },
      },
    ],
    nearby: ['hammamet', 'tunis', 'bizerte'],
  },
] as const;

/** Slugs only - the single source of truth the sitemap and route both read. */
export const citySlugs: readonly string[] = cities.map(c => c.slug);

export function getCityBySlug(slug: string): CityContent | undefined {
  return cities.find(c => c.slug === slug);
}

/**
 * Every locale × city pair the /locations/[city] route prerenders.
 *
 * Kept here rather than inline in the route so it can be asserted directly in
 * tests - importing the page module pulls next-intl's ESM build through Jest,
 * which the transform does not handle.
 */
export function getCityStaticParams<L extends string>(
  localeList: readonly L[],
): Array<{ locale: L; city: string }> {
  return localeList.flatMap(locale => cities.map(city => ({ locale, city: city.slug })));
}

/** Narrow a LocalizedText to the active locale, falling back to English. */
export function t(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text.en;
}

/**
 * The city page's own headings and labels, around the per-city copy above.
 *
 * These used to be English literals in the route, so French and Arabic pages
 * carried English headings. Same reasoning as the city copy for keeping them
 * here rather than in messages/*.json. Typed so every locale must provide
 * every string: a missing translation is a type error, not an English heading.
 */
export interface CityPageCopy {
  eyebrow: string;
  breadcrumbHome: string;
  breadcrumbCities: string;
  whyHeading: (city: string) => string;
  bagHeading: string;
  areasHeading: (city: string) => string;
  faqHeading: (city: string) => string;
  nearbyHeading: string;
  allCities: string;
}

export const CITY_PAGE_COPY = {
  en: {
    eyebrow: 'Too Fresh To Waste · Tunisia',
    breadcrumbHome: 'Home',
    breadcrumbCities: 'Locations',
    whyHeading: city => `Why food waste matters in ${city}`,
    bagHeading: 'What you will find in a bag',
    areasHeading: city => `Areas we cover in ${city}`,
    faqHeading: city => `Frequently asked questions about ${city}`,
    nearbyHeading: 'Nearby cities',
    allCities: 'See all cities we serve in Tunisia',
  },
  fr: {
    eyebrow: 'Too Fresh To Waste · Tunisie',
    breadcrumbHome: 'Accueil',
    breadcrumbCities: 'Villes',
    whyHeading: city => `Pourquoi le gaspillage alimentaire compte à ${city}`,
    bagHeading: 'Ce que vous trouverez dans un panier',
    areasHeading: city => `Les quartiers couverts à ${city}`,
    faqHeading: city => `Questions fréquentes à ${city}`,
    nearbyHeading: 'Villes voisines',
    allCities: 'Voir toutes les villes desservies en Tunisie',
  },
  ar: {
    eyebrow: 'Too Fresh To Waste · تونس',
    breadcrumbHome: 'الرئيسية',
    breadcrumbCities: 'المدن',
    whyHeading: city => `لماذا يهمّ هدر الطعام في ${city}`,
    bagHeading: 'ماذا ستجد في السلة',
    areasHeading: city => `الأحياء التي نغطيها في ${city}`,
    faqHeading: city => `أسئلة شائعة عن ${city}`,
    nearbyHeading: 'مدن قريبة',
    allCities: 'اطّلع على كل المدن التي نخدمها في تونس',
  },
} satisfies Record<Locale, CityPageCopy>;
