export type DugBeeGlowColor =
  | 'default'
  | 'red'
  | 'blue'
  | 'green'
  | 'gold'
  | 'purple'
  | 'pink'
  | 'white';

export const DUGBEE_JOKE_TOPICS = [
  'general',
  'dad',
  'animal',
  'baseball',
  'cow',
  'food',
  'weather',
  'school',
  'work',
  'sports',
  'music',
  'ai',
  'computer',
] as const;

export type DugBeeJokeTopic = typeof DUGBEE_JOKE_TOPICS[number];

export type DugBeeVisualAction =
  | { type: 'move'; target: 'left' | 'center' | 'right' | 'home' }
  | { type: 'glow'; color: DugBeeGlowColor }
  | { type: 'dance' }
  | { type: 'fire' }
  | { type: 'magic' }
  | { type: 'card_table' }
  | { type: 'roam' }
  | { type: 'box' }
  | { type: 'escape' }
  | { type: 'normal_movement' }
  | { type: 'disappear' };

export interface DugBeePersonalityIntent {
  response: string;
  speechText?: string;
  intent: string;
  source: 'dugbee_banter' | 'dugbee_joke' | 'dugbee_visual';
  visual?: DugBeeVisualAction;
}

export interface DugBeePersonalityContext {
  lastJokeTopic?: DugBeeJokeTopic | null;
  lastJokeText?: string | null;
}

const ACKNOWLEDGEMENT_RESPONSES = [
  'You got it.',
  'All good.',
  'Right there with you.',
  'Cool. I am ready for the next move.',
  'Got it. What should we do next?',
];

const THANKS_RESPONSES = [
  'Any time.',
  'You are welcome.',
  'Happy to help.',
  'That is what I am here for.',
];

const NOT_SURE_RESPONSES = [
  'No worries. Tell me what part feels fuzzy and I will slow it down.',
  'That is fair. I can explain it another way or show you the steps.',
  'We can break it down. What part should I unpack first?',
];

const EXPLAIN_RESPONSES = [
  'Absolutely. Tell me what you want more detail on, and I will walk it through step by step.',
  'Sure. Point me at the feature, button, or result, and I will explain what it does and why it matters.',
  'Yes. I can explain the concept, show the workflow, or take you to the right screen.',
];

const SHOW_ME_RESPONSES = [
  'Yes. Tell me what you want to do, and I will guide you through it.',
  'I can. Name the task or screen, and I will show the path.',
  'Sure. Give me the feature name and I will point you to it or explain the steps.',
];

// Original family-friendly jokes for DugBee. External joke pages and the local
// joke book are style/category references only; do not paste their joke text.
const JOKES: Record<DugBeeJokeTopic, string[]> = {
  general: [
    'I bought a ladder from a confident salesman. He said it was the next step up.',
    'My chair started telling jokes. I had to sit through every one.',
    'The broom got promoted because it swept the competition.',
    'I gave my plants a pep talk. They said they were rooting for me.',
    'The mirror applied for a job because it saw itself doing great things.',
    'The glue started a club because it wanted everyone to stick together.',
    'The clock was nervous at lunch because its hands were shaking.',
    'I tried to start a hide and seek tournament, but good players were hard to find.',
    'The flashlight told a scary story. It was light entertainment.',
    'The paint can was shy, but it eventually opened up.',
    'I asked the door for a joke. It said it could swing either way.',
    'The map won an award because it knew where it was going.',
    'My suitcase is always emotional. It carries a lot of baggage.',
    'The pencil joined the band because it could draw a crowd.',
    'I opened a bakery for clocks. Business is slow, but we make good time.',
    'The blanket went to school because it wanted to cover more subjects.',
    'My calendar keeps taking days off. I respect the schedule.',
    'The candle was tired because it worked both ends of the job.',
    'The spoon won the race because it had a good scoop on the competition.',
    'My shoes are great listeners. They have been with me every step.',
  ],
  dad: [
    'I only know twenty five letters of the alphabet. I do not know why.',
    'I tried to make a belt out of watches, but it was a waist of time.',
    'The elevator asked for a raise because the job had its ups and downs.',
    'I opened a restaurant on the moon. Great food, but no atmosphere.',
    'The scarecrow won an award because he was outstanding in his field.',
    'I asked my calendar if it was busy. It said every day was numbered.',
    'The lamp quit its job because it felt burned out.',
    'I told my broom to relax. It said it was swept off its feet.',
    'The shovel started a business because it had a ground floor opportunity.',
    'I tried to teach my door manners, but it kept swinging by.',
    'The pillow got promoted because it was always supporting everyone.',
    'I bought a boat made of glass. The first review said it was clearly a bad idea.',
    'The staircase is suspicious. It always seems up to something.',
    'My towel is very dramatic. It throws itself around after every shower.',
    'The ruler became mayor because everyone said it measured up.',
    'The rubber band started exercising because it wanted to stretch itself.',
    'My wallet joined a gym. It wanted to lose a few pounds.',
    'The light bulb loved compliments because they made it glow.',
    'The fence told a joke, but everyone was on the other side.',
    'My coffee filed a complaint because it got mugged.',
  ],
  animal: [
    'The dog brought a pencil to the park because he wanted to draw a crowd.',
    'The cat opened a bakery because it was good at making pawstry.',
    'The duck became a detective because every case was quacking open.',
    'The fish started a band, but only played bass.',
    'The horse took a nap standing up because it wanted stable rest.',
    'The sheep opened a salon because it knew how to give a good trim.',
    'The turtle started a delivery service. It was slow, but every package had shell tracking.',
    'The owl became a teacher because it always knew who was listening.',
    'The frog loved libraries because every book had a good ribbit.',
    'The rabbit became a banker because it was great at multiplying interest.',
    'The bee started a choir because it knew how to hum.',
    'The snail bought a sports car so everyone would say, "Look at that go."',
    'The bear opened a restaurant, but the service was a little grizzly.',
    'The goat tried yoga because it wanted to find inner bleat.',
    'The chicken joined a drumline because it had great egg-sent.',
    'The dog became a plumber because it was good at fixing leaks on walks.',
  ],
  baseball: [
    'The baseball team hired a gardener because they needed help with the field.',
    'The pitcher opened a bakery because he had a great roll.',
    'The catcher became a photographer because he knew how to frame things.',
    'The baseball brought sunscreen because it did not want to get caught in a hot corner.',
    'The coach carried a pencil because every game needed a good lineup.',
    'The bat started a band because it had a nice swing.',
    'The scoreboard stayed calm because it knew how to keep count.',
    'The umpire went to art class because he wanted to make better calls.',
    'The outfielder loved camping because he was great under fly balls.',
    'The baseball went to school because it wanted to be a little brighter around the diamond.',
    'The first baseman opened a restaurant because he was used to taking orders.',
    'The dugout told a joke, and the whole bench cracked up.',
    'The pitcher was good at birthdays because he always brought the curve ball.',
    'The baseball player liked elevators because he was always moving up in the standings.',
    'The glove wrote a book because it had a lot of catches to tell.',
    'The fan brought a blanket because the team was on a cold streak.',
    'The base coach became a tour guide because he was good at waving people home.',
    'The bat got invited everywhere because it knew how to hit it off.',
  ],
  cow: [
    'The cow started a podcast. It was all moos and good news.',
    'The cow opened a bakery because it made excellent moo-fin tops.',
    'The cow became a gardener because it was outstanding in its field.',
    'The cow joined the choir because it had a deep moo-sical voice.',
    'The cow bought a diary because it had a lot of herd feelings.',
    'The cow became a detective because it always followed the hoof prints.',
    'The cow liked math because it was good at cow-culations.',
    'The cow opened a gym called Pasture Prime.',
    'The cow became a painter because it loved moody colors.',
    'The cow brought an umbrella because the forecast called for a little drizzle.',
    'The cow became a judge because it knew when something was udder nonsense.',
    'The cow loved vacations because it needed a little moo and quiet.',
    'The cow opened a sandwich shop and called it The Grazing Table.',
    'The cow took up dancing because it loved a good barn step.',
    'The cow became a librarian because it liked quiet herds.',
    'The cow entered a spelling bee and asked if moo counted as a vowel.',
    'The cow became a weather reporter because it knew when the steaks were high.',
    'The cow refused to argue because it did not want any beef.',
  ],
  food: [
    'The pizza started a band because it had a lot of toppings.',
    'The taco became a comedian because it had a crunchy punchline.',
    'The banana went to the doctor because it was not peeling well.',
    'The sandwich opened a school because it wanted to teach layers.',
    'The soup got a medal because it was outstanding in its bowl.',
    'The cookie joined a gym because it wanted to stop crumbling under pressure.',
    'The donut became a detective because it always found the hole in the story.',
    'The cheese told jokes because it wanted everyone to have a gouda time.',
    'The carrot became a reporter because it always got to the root of the story.',
    'The waffle started a debate club because it could argue both sides.',
    'The pancake went to the beach because it wanted to flip out.',
    'The spaghetti joined a band because it could really string things together.',
    'The cupcake took a bow because it nailed the frosting act.',
    'The popcorn was popular because it always popped in at the right time.',
    'The apple joined the choir because it had a crisp note.',
    'The pickle became a lifeguard because it was great in a brine.',
  ],
  weather: [
    'The cloud started a band because it had thunder on drums.',
    'The rain joined drama club because it loved making a scene.',
    'The snowflake became a dancer because every move was unique.',
    'The wind opened a delivery service because it was great at rushing things.',
    'The sun told a joke, and everyone said it was brilliant.',
    'The fog tried to be mysterious, but I could see right through it eventually.',
    'The storm became a drummer because it had a booming personality.',
    'The umbrella got promoted because it had everyone covered.',
    'The rainbow opened a paint shop because it had every shade ready.',
    'The thermometer was honest because it always told you how it felt.',
    'The breeze became a comedian because it had light material.',
    'The snowman started a savings account because he wanted a little cold cash.',
    'The lightning bolt joined a race because it was shockingly fast.',
    'The hailstone became a judge because it was hard on everyone.',
    'The forecast joined a book club because it loved a good front.',
    'The cloud took a vacation because it needed to clear its head.',
  ],
  school: [
    'The pencil got straight A marks because it was always on point.',
    'The notebook became a singer because it had a lot of lines.',
    'The math book looked tired because it had too many problems.',
    'The ruler became class president because it measured up.',
    'The eraser was humble because it owned its mistakes.',
    'The backpack was popular because it carried the whole group.',
    'The chalk joined a comedy club because it had dry humor.',
    'The globe was good at parties because it was well rounded.',
    'The bell became a coach because it knew when to start and stop.',
    'The desk wrote a memoir because it had seen a lot of class.',
    'The scissors got detention because they kept cutting up.',
    'The teacher brought a ladder because the class had high expectations.',
    'The history book was popular because it had a great past.',
    'The art class loved the pencil because it drew applause.',
    'The science project was nervous because it was under observation.',
    'The lunch tray became a musician because it knew how to carry a tune.',
  ],
  work: [
    'The stapler was reliable because it always held things together.',
    'The printer started meditating because it needed less paper stress.',
    'The meeting invited a clock because it wanted to keep things moving.',
    'The desk lamp got employee of the month because it brightened every shift.',
    'The clipboard became a manager because it liked having things in order.',
    'The office chair took vacation because it was tired of being sat on.',
    'The spreadsheet became a gardener because it loved rows and columns.',
    'The coffee machine got promoted because it kept the whole team running.',
    'The sticky note became famous because it really stuck with people.',
    'The inbox went to therapy because it had too many unresolved issues.',
    'The pencil sharpened its resume because it wanted a finer point.',
    'The water cooler was a great listener because everyone gathered around it.',
    'The calendar requested backup because every week was booked.',
    'The file cabinet became a librarian because it loved keeping records.',
    'The keyboard asked for a break because it felt pressed.',
    'The badge became a tour guide because it knew how to get in.',
  ],
  sports: [
    'The basketball went to school because it wanted to improve its bounce.',
    'The soccer ball became a comedian because it knew how to kick off a set.',
    'The tennis racket opened a restaurant because it served everything.',
    'The golfer carried two pairs of pants in case he got a hole in one.',
    'The football team hired a baker because it needed better turnovers.',
    'The swimmer became a journalist because she loved diving into stories.',
    'The runner opened a shoe store because business was picking up pace.',
    'The referee became a librarian because quiet calls mattered.',
    'The hockey puck became a mail carrier because it slid into every box.',
    'The bowler became a singer because every frame had a nice roll.',
    'The boxer became a baker because he had a strong left hook and a good right roll.',
    'The skier started a podcast because the conversation went downhill fast.',
    'The coach brought a map because the team needed direction.',
    'The scoreboard became a banker because it knew how to keep account.',
    'The gymnast opened a cafe because everything had a good balance.',
    'The volleyball loved the beach because it could finally relax over the net.',
  ],
  music: [
    'The guitar went to the doctor because it had a fretful week.',
    'The drum told a joke, but the timing was everything.',
    'The piano opened a bakery because it knew every roll.',
    'The trumpet became a reporter because it liked to announce things.',
    'The violin started exercising because it wanted to stay in shape.',
    'The singer bought a ladder because she wanted to reach the high notes.',
    'The bass player became a fisherman because both jobs had good lines.',
    'The microphone was shy until someone gave it a little feedback.',
    'The cymbal joined a drama club because it loved a crash entrance.',
    'The band loved the calendar because it kept good dates.',
    'The saxophone opened a cafe because it had smooth service.',
    'The music stand never got lost because it always knew the score.',
    'The choir visited the bakery because it needed more rolls.',
    'The DJ became a chef because he knew how to mix things up.',
    'The metronome became a coach because it kept everyone in line.',
    'The song went hiking because it wanted a better chorus line.',
  ],
  ai: [
    'The chatbot became a waiter because it was good at taking prompts.',
    'The model joined a gym because it wanted stronger reasoning.',
    'The robot opened a bakery because it loved fresh input.',
    'The AI became a librarian because it was always looking things up.',
    'The prompt went to school because it wanted a better response.',
    'The chatbot joined a choir because it loved call and response.',
    'The neural net took a vacation because it needed to unwind.',
    'The robot learned gardening because it wanted to grow on people.',
    'The AI loved puzzles because every clue added context.',
    'The model became a coach because it liked helping people improve.',
    'The robot became a dancer because it finally found its rhythm.',
    'The prompt opened a restaurant because it knew how to get a good answer out of the kitchen.',
  ],
  computer: [
    'Why did the computer get glasses? It lost focus.',
    'The keyboard wanted a vacation because it was tired of being pressed.',
    'Why was the server always polite? It knew how to respond.',
    'The database went to therapy to work through its relations.',
    'The mouse opened a gym because it wanted a better click routine.',
    'The screen loved compliments because they made it glow.',
    'Why did the app bring a calendar? It had too many dates.',
    'The printer was shy because everyone kept asking it to make copies.',
    'The folder joined a band because it could hold a lot of notes.',
    'The laptop became a camper because it liked sleeping in tents.',
    'The password went to school because it wanted to be stronger.',
    'The charger was popular because it brought energy to every room.',
  ],
};

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function chooseStable(items: string[], seed: string): string {
  if (items.length === 0) return '';
  let hash = 0;
  const mixed = `${seed}:${Math.floor(Date.now() / 45_000)}`;
  for (let i = 0; i < mixed.length; i += 1) {
    hash = ((hash << 5) - hash + mixed.charCodeAt(i)) | 0;
  }
  return items[Math.abs(hash) % items.length];
}

function chooseJoke(items: string[], seed: string, avoid?: string | null): string {
  if (items.length === 0) return '';
  const candidates = avoid ? items.filter((item) => item !== avoid) : items;
  const pool = candidates.length > 0 ? candidates : items;
  let hash = 0;
  const mixed = `${seed}:${Date.now()}:${Math.random()}`;
  for (let i = 0; i < mixed.length; i += 1) {
    hash = ((hash << 5) - hash + mixed.charCodeAt(i)) | 0;
  }
  return pool[Math.abs(hash) % pool.length];
}

function detectExplicitJokeTopic(normalized: string): DugBeeJokeTopic | null {
  if (/\b(baseball|ballgame|ball game|pitcher|pitching|catcher|homerun|home run|bat|inning|dugout|umpire)\b/.test(normalized)) return 'baseball';
  if (/\b(cow|cows|moo|moos|cattle|calf|dairy|udder|beef|herd|pasture)\b/.test(normalized)) return 'cow';
  if (/\b(dad|father|groaner|corny)\b/.test(normalized)) return 'dad';
  if (/\b(animal|animals|dog|cat|duck|fish|horse|sheep|turtle|owl|frog|rabbit|bee|snail|bear|goat|chicken|pet|zoo)\b/.test(normalized)) return 'animal';
  if (/\b(food|pizza|taco|banana|sandwich|soup|cookie|donut|cheese|carrot|waffle|pancake|spaghetti|cupcake|popcorn|apple|pickle|restaurant|kitchen)\b/.test(normalized)) return 'food';
  if (/\b(weather|rain|snow|cloud|wind|sun|fog|storm|umbrella|rainbow|thermometer|breeze|lightning|forecast)\b/.test(normalized)) return 'weather';
  if (/\b(school|teacher|class|math|notebook|pencil|ruler|eraser|backpack|chalk|globe|desk|science|history|homework)\b/.test(normalized)) return 'school';
  if (/\b(work|job|office|meeting|printer|stapler|spreadsheet|coffee|inbox|calendar|keyboard|badge)\b/.test(normalized)) return 'work';
  if (/\b(sport|sports|football|basketball|soccer|tennis|golf|swimmer|running|runner|referee|hockey|bowling|boxer|ski|gymnast|volleyball)\b/.test(normalized)) return 'sports';
  if (/\b(music|song|band|guitar|drum|piano|trumpet|violin|singer|bass|microphone|cymbal|saxophone|dj|choir)\b/.test(normalized)) return 'music';
  if (/\b(ai|model|prompt|neural|chatbot|robot)\b/.test(normalized)) return 'ai';
  if (/\b(computer|developer|code|server|database|router|keyboard|laptop|password|printer)\b/.test(normalized)) return 'computer';
  return null;
}

function detectJokeTopic(normalized: string): DugBeeJokeTopic {
  const explicitTopic = detectExplicitJokeTopic(normalized);
  if (explicitTopic) return explicitTopic;
  return 'general';
}

function isJokeRequest(normalized: string): boolean {
  return (
    /\b(tell|give|say|share)\s+(?:me\s+)?(?:a|an|some|another|one more)?\s*(?:\w+\s+){0,4}(?:joke|jokes|funny|pun|puns)\b/.test(normalized) ||
    /\b(joke|jokes|funny|pun|puns)\s+(?:about|for)\b/.test(normalized) ||
    /^(joke|tell me something funny|make me laugh)$/.test(normalized)
  );
}

function visualIntent(normalized: string): DugBeePersonalityIntent | null {
  if (/\b(you re|you are|youre|your)\s+on\s+fire\b|\bon\s+fire\s+dugbee\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:fire',
      source: 'dugbee_visual',
      visual: { type: 'fire' },
      response: 'Thank you. Fire mode activated.',
      speechText: 'Thank you. Fire mode activated.',
    };
  }

  if (/\b(disappear|disapear|vanish|go invisible|hide for a second|hide for three seconds)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:disappear',
      source: 'dugbee_visual',
      visual: { type: 'disappear' },
      response: 'Vanishing for three seconds.',
    };
  }

  if (/\b(normal movement|normal motion|normal move|resume movement|reset movement|regular movement|move normally|go back to normal)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:normal_movement',
      source: 'dugbee_visual',
      visual: { type: 'normal_movement' },
      response: 'Normal movement restored.',
    };
  }

  if (/\b(get back in the box|back in the box|return to the box|go back in the box|go back to the box|go in your box|go into your box|get in your box|get into your box|back to your box|back to the strip|go home|come home|return home|go back home|back home)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:box',
      source: 'dugbee_visual',
      visual: { type: 'box' },
      response: 'Back in the box.',
    };
  }

  if (/\b(fly around the screen|fly around screen|fly around the app|fly around more ai|roam around|free roam|full screen roam|full screen roaming|use the whole screen)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:roam',
      source: 'dugbee_visual',
      visual: { type: 'roam' },
      response: 'Free roaming inside More AI.',
      speechText: 'Free roaming.',
    };
  }

  if (/\b(escape|break out|get out of the app|fly outside the app|fly outside the window|leave the window)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:escape',
      source: 'dugbee_visual',
      visual: { type: 'escape' },
      response: 'I can roam across the More AI window now. Leaving the app window needs a desktop overlay, so I will stay inside More AI until that is added.',
      speechText: 'I can roam across the More AI window now. Leaving the app window needs a desktop overlay.',
    };
  }

  if (/\b(card trick|blackjack trick|card table|take me to blackjack|show me a card trick)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:card_table',
      source: 'dugbee_visual',
      visual: { type: 'card_table' },
      response: 'Opening the card table. I can get us to Blackjack now, and full table-side card tricks can be wired into the game next.',
      speechText: 'Opening the card table. I can get us to Blackjack now.',
    };
  }

  if (/\b(do magic|do macic|show me magic|magic trick|number magic|number trick|guess my number|guess a number|read my mind|mind trick)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:magic',
      source: 'dugbee_visual',
      visual: { type: 'magic' },
      response: 'Think of any number. Double it, add 10, divide by 2, then subtract your original number. I predict you landed on 5.',
      speechText: 'Think of any number. Double it. Add ten. Divide by two. Now subtract your original number. I predict you landed on five.',
    };
  }

  const glow = normalized.match(/\bglow\s+(red|blue|green|gold|yellow|purple|pink|white|off|normal|default)\b/);
  if (glow) {
    const raw = glow[1];
    const color: DugBeeGlowColor =
      raw === 'yellow' ? 'gold' :
      raw === 'off' || raw === 'normal' ? 'default' :
      raw as DugBeeGlowColor;
    return {
      intent: 'dugbee_visual:glow',
      source: 'dugbee_visual',
      visual: { type: 'glow', color },
      response: color === 'default' ? 'Glow reset.' : `Glow set to ${color}.`,
    };
  }

  if (/\b(dance|disco|boogie)\b/.test(normalized)) {
    return {
      intent: 'dugbee_visual:dance',
      source: 'dugbee_visual',
      visual: { type: 'dance' },
      response: 'Dancing.',
      speechText: '',
    };
  }

  if (/\b(move|go|slide|float)\s+(?:to\s+)?(?:the\s+)?(left|right|center|middle|home)\b/.test(normalized)) {
    const targetMatch = normalized.match(/\b(left|right|center|middle|home)\b/);
    const target = targetMatch?.[1] === 'middle' ? 'center' : targetMatch?.[1] as 'left' | 'center' | 'right' | 'home';
    return {
      intent: 'dugbee_visual:move',
      source: 'dugbee_visual',
      visual: { type: 'move', target },
      response: target === 'home' ? 'Heading home.' : `Moving ${target}.`,
    };
  }

  return null;
}

export function classifyDugBeePersonalityIntent(
  text: string,
  context: DugBeePersonalityContext = {},
): DugBeePersonalityIntent | null {
  const normalized = normalize(text);
  if (!normalized) return null;

  const visual = visualIntent(normalized);
  if (visual) return visual;

  if (/^(thank you|thanks|thank ya|appreciate it|much appreciated)\b/.test(normalized)) {
    return {
      intent: 'dugbee_banter:thanks',
      source: 'dugbee_banter',
      response: chooseStable(THANKS_RESPONSES, normalized),
    };
  }

  if (/^(ok|okay|cool|nice|got it|alright|all right|sounds good|perfect|great)$/.test(normalized)) {
    return {
      intent: 'dugbee_banter:ack',
      source: 'dugbee_banter',
      response: chooseStable(ACKNOWLEDGEMENT_RESPONSES, normalized),
    };
  }

  if (/^(tell me another one|tell me another joke|another one|another joke|one more|one more joke|next joke)$/.test(normalized) || /\b(another|one more|next)\b.*\b(joke|funny|pun)\b/.test(normalized)) {
    const topic = detectExplicitJokeTopic(normalized) ?? context.lastJokeTopic ?? 'general';
    return {
      intent: `dugbee_joke:${topic}`,
      source: 'dugbee_joke',
      response: chooseJoke(JOKES[topic], `${normalized}:${topic}`, context.lastJokeText),
    };
  }

  if (isJokeRequest(normalized)) {
    const topic = detectJokeTopic(normalized);
    return {
      intent: `dugbee_joke:${topic}`,
      source: 'dugbee_joke',
      response: chooseJoke(JOKES[topic], normalized, context.lastJokeText),
    };
  }

  if (/\bare you blonde\b/.test(normalized)) {
    return {
      intent: 'dugbee_banter:identity',
      source: 'dugbee_banter',
      response: 'Not exactly. I am more gold glow, helpful wiring, and questionable antenna confidence.',
    };
  }

  if (/\b(i am not sure|i m not sure|not sure about that|i dont know|i do not know|unsure)\b/.test(normalized)) {
    return {
      intent: 'dugbee_banter:uncertain',
      source: 'dugbee_banter',
      response: chooseStable(NOT_SURE_RESPONSES, normalized),
    };
  }

  if (/\b(can you|could you|will you)?\s*(explain more|explain that more|say more|go deeper|more detail)\b/.test(normalized)) {
    return {
      intent: 'dugbee_banter:explain_more',
      source: 'dugbee_banter',
      response: chooseStable(EXPLAIN_RESPONSES, normalized),
    };
  }

  if (/\b(can you|could you|will you)?\s*(show me how|show me what to do|walk me through|guide me)\b/.test(normalized)) {
    return {
      intent: 'dugbee_banter:show_me',
      source: 'dugbee_banter',
      response: chooseStable(SHOW_ME_RESPONSES, normalized),
    };
  }

  return null;
}
