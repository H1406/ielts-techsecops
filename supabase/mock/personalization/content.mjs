// Content banks for the personalization mock seed: skill tags, reading passages, listening scenarios,
// grammar/vocabulary items, writing and speaking prompts. Plain data, no randomness: generate.mjs picks from it
// with a fixed seed. Every quiz key here follows the format of public.task_questions.answer (FR-HW02):
// single = option index, multi = sorted indices, tfng/ynng = label, gap = accepted variants.

/** Fine-grained skill tags (proposed personalization.skill_tags). `skill` is the public.skill enum value. */
export const TAGS = [
  ['r.main_idea', 'reading', 'Main idea / paragraph purpose', 'Ý chính đoạn văn'],
  ['r.detail', 'reading', 'Locating specific detail', 'Tìm thông tin chi tiết'],
  ['r.tfng', 'reading', 'True / False / Not given judgements', 'Câu True/False/Not given'],
  ['r.inference', 'reading', 'Inference and writer\'s view', 'Suy luận, quan điểm tác giả'],
  ['r.vocab_in_context', 'reading', 'Vocabulary in context', 'Đoán nghĩa từ theo ngữ cảnh'],
  ['l.numbers_spelling', 'listening', 'Numbers, dates and spelled names', 'Nghe số, ngày tháng, đánh vần'],
  ['l.detail', 'listening', 'Specific detail and paraphrase', 'Nghe chi tiết, diễn đạt lại'],
  ['l.distractor', 'listening', 'Corrections and distractors', 'Bẫy: thông tin bị sửa lại'],
  ['w.TA', 'writing', 'Task achievement / response', 'Đáp ứng yêu cầu đề (TA/TR)'],
  ['w.CC', 'writing', 'Coherence and cohesion', 'Mạch lạc, liên kết (CC)'],
  ['w.LR', 'writing', 'Lexical resource (writing)', 'Từ vựng trong bài viết (LR)'],
  ['w.GRA', 'writing', 'Grammatical range and accuracy (writing)', 'Ngữ pháp trong bài viết (GRA)'],
  ['s.FC', 'speaking', 'Fluency and coherence', 'Độ trôi chảy (FC)'],
  ['s.LR', 'speaking', 'Lexical resource (speaking)', 'Từ vựng khi nói (LR)'],
  ['s.GRA', 'speaking', 'Grammatical range and accuracy (speaking)', 'Ngữ pháp khi nói (GRA)'],
  ['s.P', 'speaking', 'Pronunciation', 'Phát âm (P)'],
  ['g.tenses', 'vocabulary', 'Verb tenses', 'Thì động từ'],
  ['g.articles', 'vocabulary', 'Articles a / an / the', 'Mạo từ'],
  ['g.agreement', 'vocabulary', 'Subject-verb agreement', 'Hòa hợp chủ ngữ - động từ'],
  ['v.collocation', 'vocabulary', 'Collocations', 'Cụm từ cố định (collocation)'],
  ['v.word_form', 'vocabulary', 'Word formation', 'Dạng từ (word form)'],
];

/** Which criterion key of public.grades.criteria each W/S tag is measured by. */
export const CRITERION_TAG = {
  writing: { TA: 'w.TA', CC: 'w.CC', LR: 'w.LR', GRA: 'w.GRA' },
  speaking: { FC: 's.FC', LR: 's.LR', GRA: 's.GRA', P: 's.P' },
};

// Week keys: E = entrance week (diagnostic), 1..4 = regular weeks.
export const THEMES = { E: 'Green cities', 1: 'Online learning', 2: 'Sleep and health', 3: 'AI at work', 4: 'Plastic waste' };

// ------------------------------------------------------------------ reading: one passage per week, 12 items
// Each item: [level e|s|h, tags, kind, prompt, options|null, answer, wordLimit|null, explanation|null]
export const READING = {
  E: {
    passage:
      'A. Over the past twenty years, many cities have started to treat parks as essential infrastructure rather than decoration. ' +
      'Singapore\'s "city in a garden" policy, launched in 1967, has added more than 300 kilometres of park connectors.\n' +
      'B. Researchers in Copenhagen found that residents living within 300 metres of a green area reported 20 per cent less stress ' +
      'than those living further away. The study did not, however, measure physical health.\n' +
      'C. Critics argue that new parks can push up house prices and force poorer families out of a neighbourhood, a process ' +
      'sometimes called "green gentrification".\n' +
      'D. Planners now try to involve local communities early, so that new green spaces serve the people who already live there.',
    items: [
      ['e', ['r.main_idea'], 'single', 'What is paragraph A mainly about?', ['Parks as essential city infrastructure', 'The history of Singapore', 'Why parks are only decoration', 'The cost of park connectors'], 0, null, null],
      ['e', ['r.detail'], 'gap', 'Singapore has added more than ______ kilometres of park connectors.', null, ['300', 'three hundred'], 2, null],
      ['e', ['r.tfng'], 'tfng', 'People living near green areas in Copenhagen reported less stress.', null, 'true', null, 'Paragraph B: 20 per cent less stress.'],
      ['e', ['r.vocab_in_context'], 'single', 'In paragraph A, "essential" is closest in meaning to:', ['very necessary', 'expensive', 'optional', 'beautiful'], 0, null, null],
      ['s', ['r.main_idea'], 'single', 'Which paragraph describes a possible negative effect of new parks?', ['Paragraph A', 'Paragraph B', 'Paragraph C', 'Paragraph D'], 2, null, null],
      ['s', ['r.detail'], 'gap', 'When poorer families are forced out by new parks, this is called green ______.', null, ['gentrification'], 1, null],
      ['s', ['r.tfng', 'r.inference'], 'tfng', 'The Copenhagen study showed that green areas improve physical health.', null, 'not_given', null, 'Physical health was not measured.'],
      ['s', ['r.vocab_in_context'], 'single', 'In paragraph C, "push up" is closest in meaning to:', ['increase', 'reduce', 'hide', 'stabilise'], 0, null, null],
      ['h', ['r.tfng', 'r.detail'], 'tfng', 'Singapore\'s policy began in the twenty-first century.', null, 'false', null, 'It was launched in 1967.'],
      ['h', ['r.tfng'], 'tfng', 'Most planners today ignore what local communities want.', null, 'false', null, 'Paragraph D: planners try to involve communities early.'],
      ['h', ['r.inference'], 'multi', 'Which TWO ideas does the writer present in paragraphs C and D?', ['New parks can have social costs', 'Cities should stop building parks', 'Communities should be consulted early', 'House prices never change', 'Only rich people use parks'], [0, 2], null, null],
      ['h', ['r.inference'], 'ynng', 'The writer suggests that green spaces should serve existing residents.', null, 'yes', null, null],
    ],
  },
  1: {
    passage:
      'A. Online courses were once seen as a poor substitute for classroom teaching. Since 2020, however, enrolment in online degrees ' +
      'has more than doubled in several Asian countries.\n' +
      'B. A 2023 survey of 4,000 students found that 62 per cent valued the flexibility of studying at their own pace. Yet only a third ' +
      'said they finished every module they started.\n' +
      'C. Teachers report that the biggest challenge is keeping learners motivated without face-to-face contact. Short weekly goals and ' +
      'regular feedback appear to help.\n' +
      'D. Some universities now combine online lectures with small in-person workshops, a model known as "blended learning".',
    items: [
      ['e', ['r.main_idea'], 'single', 'What is paragraph C mainly about?', ['The cost of online degrees', 'Keeping online learners motivated', 'The history of universities', 'Exam results in Asia'], 1, null, null],
      ['e', ['r.detail'], 'gap', 'The 2023 survey asked ______ students.', null, ['4000', '4,000', 'four thousand'], 2, null],
      ['e', ['r.tfng'], 'tfng', 'Most students in the survey liked studying at their own pace.', null, 'true', null, '62 per cent valued flexibility.'],
      ['e', ['r.vocab_in_context'], 'single', 'In paragraph A, "substitute" means:', ['replacement', 'teacher', 'improvement', 'reward'], 0, null, null],
      ['s', ['r.main_idea'], 'single', 'Which paragraph names a mixed model of teaching?', ['Paragraph A', 'Paragraph B', 'Paragraph C', 'Paragraph D'], 3, null, null],
      ['s', ['r.detail'], 'gap', 'Combining online lectures with in-person workshops is called ______ learning.', null, ['blended'], 1, null],
      ['s', ['r.tfng', 'r.inference'], 'tfng', 'Online degrees are now cheaper than classroom degrees.', null, 'not_given', null, 'Cost is not discussed.'],
      ['s', ['r.vocab_in_context'], 'single', 'In paragraph B, "Yet" signals:', ['a contrast', 'an example', 'a cause', 'a conclusion'], 0, null, null],
      ['h', ['r.tfng', 'r.detail'], 'tfng', 'Two thirds of students finished every module they started.', null, 'false', null, 'Only a third did.'],
      ['h', ['r.tfng'], 'tfng', 'Enrolment in online degrees has fallen in some Asian countries since 2020.', null, 'false', null, 'It has more than doubled.'],
      ['h', ['r.inference'], 'multi', 'Which TWO things seem to help online learners, according to the passage?', ['Short weekly goals', 'Longer lectures', 'Regular feedback', 'Fewer modules', 'Studying alone'], [0, 2], null, null],
      ['h', ['r.inference'], 'ynng', 'The writer thinks online courses are still a poor substitute for classrooms.', null, 'no', null, 'The writer says this was a past view.'],
    ],
  },
  2: {
    passage:
      'A. Teenagers need between eight and ten hours of sleep a night, yet surveys suggest that most get fewer than seven.\n' +
      'B. Part of the problem is biological: during adolescence the body releases the sleep hormone melatonin about two hours later ' +
      'than in adults, so teenagers naturally feel awake late at night.\n' +
      'C. Screens make matters worse. Blue light from phones delays melatonin further, and social media keeps the brain alert.\n' +
      'D. When one school district in the United States moved its start time from 7:30 to 8:30, attendance rose and car accidents ' +
      'involving teenage drivers fell by 16 per cent.',
    items: [
      ['e', ['r.main_idea'], 'single', 'What is paragraph B mainly about?', ['A biological reason for late sleep', 'The dangers of driving', 'How to buy melatonin', 'School timetables'], 0, null, null],
      ['e', ['r.detail'], 'gap', 'Teenagers need between eight and ______ hours of sleep a night.', null, ['ten', '10'], 1, null],
      ['e', ['r.tfng'], 'tfng', 'Blue light from phones can delay melatonin.', null, 'true', null, null],
      ['e', ['r.vocab_in_context'], 'single', 'In paragraph C, "alert" is closest in meaning to:', ['awake and active', 'worried', 'tired', 'angry'], 0, null, null],
      ['s', ['r.main_idea'], 'single', 'Which paragraph gives the result of a change in school start time?', ['Paragraph A', 'Paragraph B', 'Paragraph C', 'Paragraph D'], 3, null, null],
      ['s', ['r.detail'], 'gap', 'The school district moved its start time to ______.', null, ['8:30', '8.30', 'eight thirty'], 2, null],
      ['s', ['r.tfng', 'r.inference'], 'tfng', 'Students in the district also got better exam results after the change.', null, 'not_given', null, 'Exam results are not mentioned.'],
      ['s', ['r.vocab_in_context'], 'single', 'In paragraph C, "make matters worse" means:', ['increase the problem', 'solve the problem', 'explain the problem', 'measure the problem'], 0, null, null],
      ['h', ['r.tfng', 'r.detail'], 'tfng', 'In teenagers, melatonin is released about two hours earlier than in adults.', null, 'false', null, 'It is released later.'],
      ['h', ['r.tfng'], 'tfng', 'Car accidents involving teenage drivers fell after the later start time.', null, 'true', null, 'They fell by 16 per cent.'],
      ['h', ['r.inference'], 'multi', 'Which TWO causes of short sleep does the passage mention?', ['Biology', 'Homework', 'Screens and social media', 'Noise', 'Diet'], [0, 2], null, null],
      ['h', ['r.inference'], 'ynng', 'The writer implies that teenagers who sleep late are simply lazy.', null, 'no', null, 'The writer gives biological reasons.'],
    ],
  },
  3: {
    passage:
      'A. Artificial intelligence is changing office work faster than many experts predicted. A 2024 study estimated that 40 per cent ' +
      'of working hours could be affected by language-based AI tools.\n' +
      'B. The jobs most affected are not always the lowest paid. Tasks such as drafting reports, summarising documents and answering ' +
      'routine emails are common in well-paid professions.\n' +
      'C. Some companies report that staff save around five hours a week, but they also warn that errors made by AI can be hard to spot.\n' +
      'D. Unions are asking for training programmes so that workers can learn to supervise AI rather than be replaced by it.',
    items: [
      ['e', ['r.main_idea'], 'single', 'What is paragraph D mainly about?', ['Workers learning to supervise AI', 'Salaries in offices', 'The history of unions', 'AI errors'], 0, null, null],
      ['e', ['r.detail'], 'gap', 'Some staff save around ______ hours a week.', null, ['five', '5'], 1, null],
      ['e', ['r.tfng'], 'tfng', 'AI tools can be used to summarise documents.', null, 'true', null, null],
      ['e', ['r.vocab_in_context'], 'single', 'In paragraph B, "routine" emails are:', ['ordinary and regular', 'urgent', 'secret', 'very long'], 0, null, null],
      ['s', ['r.main_idea'], 'single', 'Which paragraph mentions a risk of using AI?', ['Paragraph A', 'Paragraph B', 'Paragraph C', 'Paragraph D'], 2, null, null],
      ['s', ['r.detail'], 'gap', 'The 2024 study estimated that ______ per cent of working hours could be affected.', null, ['40', 'forty'], 1, null],
      ['s', ['r.tfng', 'r.inference'], 'tfng', 'Most companies have already reduced the number of office staff.', null, 'not_given', null, null],
      ['s', ['r.vocab_in_context'], 'single', 'In paragraph C, "spot" is closest in meaning to:', ['notice', 'clean', 'cause', 'repeat'], 0, null, null],
      ['h', ['r.tfng', 'r.detail'], 'tfng', 'The jobs most affected by AI are always the lowest paid.', null, 'false', null, 'Paragraph B says the opposite.'],
      ['h', ['r.tfng'], 'tfng', 'Experts expected AI to change office work this quickly.', null, 'false', null, 'It is faster than many predicted.'],
      ['h', ['r.inference'], 'multi', 'Which TWO concerns are raised in paragraphs C and D?', ['AI errors are hard to notice', 'AI is too expensive', 'Workers may be replaced', 'Emails are too long', 'Unions are too small'], [0, 2], null, null],
      ['h', ['r.inference'], 'ynng', 'The writer believes training can help workers keep their jobs.', null, 'yes', null, null],
    ],
  },
  4: {
    passage:
      'A. Around 400 million tonnes of plastic are produced every year, and less than 10 per cent of it is recycled.\n' +
      'B. Bans on single-use plastic bags have spread to more than 100 countries. In Rwanda, plastic bags have been illegal since 2008.\n' +
      'C. Recycling alone cannot solve the problem, because many plastics lose quality each time they are processed.\n' +
      'D. Some researchers argue that the most effective solution is to design products that use less plastic in the first place, ' +
      'together with refill systems in shops.',
    items: [
      ['e', ['r.main_idea'], 'single', 'What is paragraph B mainly about?', ['Bans on plastic bags', 'How plastic is made', 'Refill shops', 'Plastic quality'], 0, null, null],
      ['e', ['r.detail'], 'gap', 'Plastic bags have been illegal in Rwanda since ______.', null, ['2008'], 1, null],
      ['e', ['r.tfng'], 'tfng', 'Less than 10 per cent of plastic is recycled.', null, 'true', null, null],
      ['e', ['r.vocab_in_context'], 'single', 'In paragraph B, "single-use" means used:', ['only once', 'by one person', 'every day', 'in one country'], 0, null, null],
      ['s', ['r.main_idea'], 'single', 'Which paragraph explains why recycling is not enough?', ['Paragraph A', 'Paragraph B', 'Paragraph C', 'Paragraph D'], 2, null, null],
      ['s', ['r.detail'], 'gap', 'Bans on single-use bags exist in more than ______ countries.', null, ['100', 'one hundred'], 2, null],
      ['s', ['r.tfng', 'r.inference'], 'tfng', 'Rwanda recycles more plastic than any other country.', null, 'not_given', null, null],
      ['s', ['r.vocab_in_context'], 'single', 'In paragraph D, "in the first place" means:', ['from the beginning', 'in the best position', 'first of all', 'at home'], 0, null, null],
      ['h', ['r.tfng', 'r.detail'], 'tfng', 'Around 400 million tonnes of plastic are recycled every year.', null, 'false', null, 'That is the amount produced.'],
      ['h', ['r.tfng'], 'tfng', 'Plastics can lose quality when they are recycled.', null, 'true', null, null],
      ['h', ['r.inference'], 'multi', 'Which TWO solutions do researchers in paragraph D support?', ['Using less plastic in products', 'Burning plastic', 'Refill systems in shops', 'More plastic bags', 'Exporting waste'], [0, 2], null, null],
      ['h', ['r.inference'], 'ynng', 'The writer suggests that recycling is the complete answer.', null, 'no', null, null],
    ],
  },
};

// ------------------------------------------------------------------ listening: scenario data → 12 generated items
export const LISTENING = {
  E: { topic: 'Joining a sports centre', name: 'Harrington', street: 'Brookfield', phone: '0412 556 908', day: '14th March',
       priceSaid: '45', priceFinal: '54', timeSaid: '6 pm', timeFinal: '7 pm', ref: 'SC2291',
       choices: ['swimming pool', 'gym', 'tennis courts', 'sauna', 'yoga studio'], chosen: [0, 4], rejected: 'tennis courts' },
  1: { topic: 'Enrolling in an evening course', name: 'Whitcombe', street: 'Larkspur', phone: '0398 220 417', day: '2nd October',
       priceSaid: '120', priceFinal: '210', timeSaid: 'Tuesday', timeFinal: 'Thursday', ref: 'EV4473',
       choices: ['photography', 'cooking', 'Spanish', 'web design', 'pottery'], chosen: [1, 3], rejected: 'photography' },
  2: { topic: 'Booking a health check', name: 'Pemberton', street: 'Ashgrove', phone: '0421 905 663', day: '23rd June',
       priceSaid: '80', priceFinal: '68', timeSaid: '9.15', timeFinal: '9.45', ref: 'HC1180',
       choices: ['blood test', 'eye test', 'hearing test', 'dental check', 'fitness test'], chosen: [0, 2], rejected: 'dental check' },
  3: { topic: 'Renting a shared office desk', name: 'Okonkwo', street: 'Fairhaven', phone: '0455 371 289', day: '1st August',
       priceSaid: '300', priceFinal: '350', timeSaid: '3 months', timeFinal: '6 months', ref: 'OD7764',
       choices: ['printer access', 'meeting room', 'parking space', 'locker', 'kitchen'], chosen: [1, 3], rejected: 'parking space' },
  4: { topic: 'Volunteering for a beach clean-up', name: 'Lindqvist', street: 'Seabrook', phone: '0437 618 052', day: '19th April',
       priceSaid: '12', priceFinal: '15', timeSaid: '8 am', timeFinal: '7.30 am', ref: 'BC3307',
       choices: ['gloves', 'lunch', 'transport', 'T-shirt', 'certificate'], chosen: [0, 4], rejected: 'transport' },
};

const spell = (w) => w.toUpperCase().split('').join('-');

/** 12 listening items (4 per level) and a transcript, built from one scenario. */
export function listeningItems(sc) {
  const transcript =
    `[Mock transcript: ${sc.topic}] ` +
    `A: Hello, I'd like to sign up, please. B: Of course. Can I have your surname? A: It's ${sc.name}, that's ${spell(sc.name)}. ` +
    `B: And your address? A: 27 ${sc.street} Road, ${spell(sc.street)}. B: A contact number? A: ${sc.phone}. ` +
    `B: Your reference is ${sc.ref}. The start date is the ${sc.day}. The fee is ${sc.priceSaid} dollars... oh sorry, that was last year's price, ` +
    `it's ${sc.priceFinal} now. We meet at ${sc.timeSaid}, no wait, it moved to ${sc.timeFinal}. ` +
    `A: Which extras are included? B: The ${sc.choices[sc.chosen[0]]} and the ${sc.choices[sc.chosen[1]]}. ` +
    `The ${sc.rejected} used to be included, but not any more.`;
  const items = [
    ['e', ['l.numbers_spelling'], 'gap', 'Surname: ______', null, [sc.name], 1, null],
    ['e', ['l.numbers_spelling'], 'gap', 'House number in the address: ______', null, ['27', 'twenty-seven', 'twenty seven'], 2, null],
    ['e', ['l.detail'], 'single', 'What is the conversation about?', [sc.topic, 'Complaining about a service', 'Asking for a refund', 'Changing a password'], 0, null, null],
    ['e', ['l.detail'], 'single', `Which extra is included?`, [sc.choices[sc.chosen[0]], 'free parking', 'a discount card', 'a gift voucher'], 0, null, null],
    ['s', ['l.numbers_spelling'], 'gap', 'Contact number: ______', null, [sc.phone, sc.phone.replace(/ /g, '')], 3, null],
    ['s', ['l.numbers_spelling'], 'gap', 'Start date: the ______', null, [sc.day], 2, null],
    ['s', ['l.detail'], 'single', 'The reference number is:', [sc.ref, sc.ref.slice(0, 2) + sc.ref.slice(2).split('').reverse().join(''), sc.ref.replace(/\d$/, '0'), 'No reference is given'], 0, null, null],
    ['s', ['l.distractor'], 'gap', 'Meeting time / length: ______', null, [sc.timeFinal], 2, `It changed from ${sc.timeSaid} to ${sc.timeFinal}.`],
    ['h', ['l.distractor', 'l.numbers_spelling'], 'gap', 'Fee: ______ dollars', null, [sc.priceFinal], 1, `${sc.priceSaid} was last year's price.`],
    ['h', ['l.distractor'], 'single', `What is said about the ${sc.rejected}?`, ['It is no longer included', 'It is included', 'It costs extra', 'It is closed for repairs'], 0, null, null],
    ['h', ['l.detail', 'l.distractor'], 'multi', 'Which TWO extras are included?', sc.choices, [...sc.chosen].sort(), null, null],
    ['h', ['l.numbers_spelling'], 'gap', 'Street name: ______ Road', null, [sc.street], 1, null],
  ];
  return { transcript, items };
}

// ------------------------------------------------------------------ grammar + vocabulary bank (skill 'vocabulary')
// [tag, level, kind, prompt, options|null, answer, wordLimit|null]
export const LANGUAGE_BANK = [
  // g.tenses
  ['g.tenses', 'e', 'gap', 'Yesterday she ______ (go) to the library after school.', null, ['went'], 1],
  ['g.tenses', 'e', 'gap', 'My brother usually ______ (play) football on Sundays.', null, ['plays'], 1],
  ['g.tenses', 'e', 'single', 'Look! It ______ outside.', ['is raining', 'rains', 'rained', 'has rain'], 0, null],
  ['g.tenses', 'e', 'gap', 'We ______ (watch) a film when the power went out.', null, ['were watching'], 2],
  ['g.tenses', 's', 'gap', 'She ______ (live) in Hanoi since 2019.', null, ['has lived', 'has been living'], 3],
  ['g.tenses', 's', 'single', 'By the time we arrived, the lecture ______.', ['had started', 'has started', 'starts', 'was start'], 0, null],
  ['g.tenses', 's', 'gap', 'If it ______ (rain) tomorrow, we will stay at home.', null, ['rains'], 1],
  ['g.tenses', 's', 'single', 'The number of tourists ______ steadily since 2015.', ['has risen', 'rose', 'rises', 'is rising'], 0, null],
  ['g.tenses', 'h', 'gap', 'By 2030, the city ______ (build) three new metro lines.', null, ['will have built'], 3],
  ['g.tenses', 'h', 'single', 'If I ______ about the exam earlier, I would have studied harder.', ['had known', 'knew', 'have known', 'would know'], 0, null],
  ['g.tenses', 'h', 'gap', 'She was tired because she ______ (study) all night.', null, ['had been studying', 'had studied'], 3],
  ['g.tenses', 'h', 'single', 'This time next week, I ______ on a beach in Phu Quoc.', ['will be lying', 'will lie', 'am lying', 'lie'], 0, null],
  // g.articles
  ['g.articles', 'e', 'single', 'She is ______ honest person.', ['an', 'a', 'the', '(no article)'], 0, null],
  ['g.articles', 'e', 'single', 'I saw ______ elephant at the zoo.', ['an', 'a', 'the', '(no article)'], 0, null],
  ['g.articles', 'e', 'single', '______ sun rises in the east.', ['The', 'A', 'An', '(no article)'], 0, null],
  ['g.articles', 'e', 'single', 'He wants to be ______ engineer.', ['an', 'a', 'the', '(no article)'], 0, null],
  ['g.articles', 's', 'single', '______ education is important for everyone.', ['(no article)', 'The', 'An', 'A'], 0, null],
  ['g.articles', 's', 'single', 'She plays ______ piano very well.', ['the', 'a', 'an', '(no article)'], 0, null],
  ['g.articles', 's', 'single', 'We stayed at ______ hotel near the beach. ______ hotel was very clean.', ['a / The', 'the / A', 'a / A', 'the / the'], 0, null],
  ['g.articles', 's', 'single', 'Many people travel by ______ train in Vietnam.', ['(no article)', 'the', 'a', 'an'], 0, null],
  ['g.articles', 'h', 'single', '______ unemployed often find it hard to get loans.', ['The', 'An', 'A', '(no article)'], 0, null],
  ['g.articles', 'h', 'single', 'He was elected ______ president of the club last year.', ['(no article)', 'a', 'an', 'the'], 0, null],
  ['g.articles', 'h', 'single', '______ Mekong River flows through six countries.', ['The', 'A', '(no article)', 'An'], 0, null],
  ['g.articles', 'h', 'single', 'It was ______ most useful course I have ever taken.', ['the', 'a', 'an', '(no article)'], 0, null],
  // g.agreement
  ['g.agreement', 'e', 'single', 'My parents ______ teachers.', ['are', 'is', 'am', 'be'], 0, null],
  ['g.agreement', 'e', 'single', 'She ______ to work by bus.', ['goes', 'go', 'going', 'gone'], 0, null],
  ['g.agreement', 'e', 'single', 'The children ______ playing in the park.', ['are', 'is', 'was', 'be'], 0, null],
  ['g.agreement', 'e', 'single', 'There ______ a book on the table.', ['is', 'are', 'were', 'be'], 0, null],
  ['g.agreement', 's', 'single', 'Everyone in the class ______ the answer.', ['knows', 'know', 'are knowing', 'have known'], 0, null],
  ['g.agreement', 's', 'single', 'The news ______ surprising.', ['was', 'were', 'are', 'have been'], 0, null],
  ['g.agreement', 's', 'single', 'Neither the teacher nor the students ______ ready.', ['were', 'was', 'is', 'has been'], 0, null],
  ['g.agreement', 's', 'single', 'The quality of the products ______ improved.', ['has', 'have', 'are', 'were'], 0, null],
  ['g.agreement', 'h', 'single', 'A number of students ______ asked for extra lessons.', ['have', 'has', 'is', 'was'], 0, null],
  ['g.agreement', 'h', 'single', 'The number of cars on the roads ______ increasing.', ['is', 'are', 'were', 'have been'], 0, null],
  ['g.agreement', 'h', 'single', 'Each of the proposals ______ its advantages.', ['has', 'have', 'are having', 'were'], 0, null],
  ['g.agreement', 'h', 'single', 'Statistics ______ my favourite subject at university.', ['was', 'were', 'are', 'have been'], 0, null],
  // v.collocation
  ['v.collocation', 'e', 'single', 'I need to ______ my homework tonight.', ['do', 'make', 'take', 'have'], 0, null],
  ['v.collocation', 'e', 'single', 'Can you ______ me a favour?', ['do', 'make', 'give', 'take'], 0, null],
  ['v.collocation', 'e', 'single', 'She ______ a lot of mistakes in her essay.', ['made', 'did', 'took', 'had'], 0, null],
  ['v.collocation', 'e', 'single', 'Let\'s ______ a break.', ['take', 'make', 'do', 'go'], 0, null],
  ['v.collocation', 's', 'single', 'The government should ______ action on pollution.', ['take', 'make', 'do', 'give'], 0, null],
  ['v.collocation', 's', 'single', 'Smoking can ______ serious damage to your health.', ['cause', 'make', 'do', 'bring'], 0, null],
  ['v.collocation', 's', 'single', 'Students need to ______ attention in class.', ['pay', 'give', 'make', 'take'], 0, null],
  ['v.collocation', 's', 'single', 'Many families ______ a living from farming.', ['make', 'do', 'earn', 'take'], 0, null],
  ['v.collocation', 'h', 'single', 'The new policy has ______ a significant impact on traffic.', ['had', 'done', 'given', 'taken'], 0, null],
  ['v.collocation', 'h', 'single', 'Technology plays a ______ role in modern education.', ['crucial', 'strong', 'heavy', 'high'], 0, null],
  ['v.collocation', 'h', 'single', 'The company ______ a record profit last year.', ['posted', 'did', 'got up', 'reached up'], 0, null],
  ['v.collocation', 'h', 'single', 'Parents should ______ a good example for their children.', ['set', 'make', 'do', 'put'], 0, null],
  // v.word_form
  ['v.word_form', 'e', 'gap', 'She is very ______ (help) to new students.', null, ['helpful'], 1],
  ['v.word_form', 'e', 'gap', 'The film was really ______ (bore).', null, ['boring'], 1],
  ['v.word_form', 'e', 'gap', 'He drives very ______ (careful).', null, ['carefully'], 1],
  ['v.word_form', 'e', 'gap', 'Good ______ (communicate) is important at work.', null, ['communication'], 1],
  ['v.word_form', 's', 'gap', 'The ______ (economy) situation has improved.', null, ['economic'], 1],
  ['v.word_form', 's', 'gap', 'Air ______ (pollute) is a serious problem in big cities.', null, ['pollution'], 1],
  ['v.word_form', 's', 'gap', 'Regular exercise has many ______ (benefit) effects.', null, ['beneficial'], 1],
  ['v.word_form', 's', 'gap', 'There has been a ______ (significance) rise in prices.', null, ['significant'], 1],
  ['v.word_form', 'h', 'gap', 'The ______ (accessible) of online courses is a major advantage.', null, ['accessibility'], 1],
  ['v.word_form', 'h', 'gap', 'Many species are threatened with ______ (extinct).', null, ['extinction'], 1],
  ['v.word_form', 'h', 'gap', 'The results were ______ (surprise) similar across all groups.', null, ['surprisingly'], 1],
  ['v.word_form', 'h', 'gap', 'Governments must ______ (priority) investment in public transport.', null, ['prioritise', 'prioritize'], 1],
];

// ------------------------------------------------------------------ writing + speaking
export const WRITING = {
  E: { prompt: 'Some people think cities should spend more money on parks and green spaces, while others think housing is more important. Discuss both views and give your own opinion. Write at least 250 words.',
       topic: 'green spaces', side1: 'parks improve mental health and give children a safe place to play', side2: 'many families still cannot afford a decent home' },
  1: { prompt: 'Online courses will soon replace traditional classrooms. To what extent do you agree or disagree? Write at least 250 words.',
       topic: 'online learning', side1: 'online courses are flexible and cheaper for students in rural areas', side2: 'many learners lose motivation without a teacher in the room' },
  2: { prompt: 'Schools should start later in the morning so that teenagers can sleep more. Do the advantages outweigh the disadvantages? Write at least 250 words.',
       topic: 'school start times', side1: 'students who sleep more concentrate better and have fewer accidents', side2: 'later classes can be difficult for working parents' },
  3: { prompt: 'Artificial intelligence will create more jobs than it destroys. Discuss both views and give your opinion. Write at least 250 words.',
       topic: 'artificial intelligence', side1: 'new industries and roles are appearing around AI tools', side2: 'routine office jobs may disappear quickly' },
  4: { prompt: 'Governments should ban all single-use plastic products. To what extent do you agree or disagree? Write at least 250 words.',
       topic: 'plastic waste', side1: 'bans reduce pollution in rivers and oceans quickly', side2: 'small businesses may struggle to find cheap alternatives' },
};

export const SPEAKING = {
  E: 'Describe a park or green space you like to visit. You should say: where it is, how often you go, what you do there, and explain why you like it. Record 1–2 minutes.',
  1: 'Describe an online course or video lesson that helped you. You should say: what it was, how you found it, what you learned, and explain why it was useful. Record 1–2 minutes.',
  2: 'Describe a time when you did not get enough sleep. You should say: when it was, why it happened, how you felt, and explain what you did the next day. Record 1–2 minutes.',
  3: 'Describe a piece of technology you use every day. You should say: what it is, how you use it, how long you have had it, and explain how your life would change without it. Record 1–2 minutes.',
  4: 'Describe something you do to protect the environment. You should say: what it is, when you started, how often you do it, and explain why it is important to you. Record 1–2 minutes.',
};

export const VOCAB = {
  1: [['flexible', 'linh hoạt', 'Online courses are flexible.'], ['motivation', 'động lực', 'Motivation drops without feedback.'], ['enrolment', 'sự ghi danh', 'Enrolment has doubled.'], ['blended', 'kết hợp', 'Blended learning mixes online and offline.'], ['self-paced', 'tự điều chỉnh tốc độ', 'A self-paced course suits busy adults.']],
  2: [['deprivation', 'sự thiếu hụt', 'Sleep deprivation affects memory.'], ['hormone', 'hoóc-môn', 'Melatonin is a sleep hormone.'], ['alert', 'tỉnh táo', 'Coffee keeps me alert.'], ['adolescence', 'tuổi vị thành niên', 'Adolescence is a time of change.'], ['attendance', 'sự chuyên cần', 'Attendance rose after the change.']],
  3: [['automate', 'tự động hóa', 'Banks automate routine checks.'], ['supervise', 'giám sát', 'Staff supervise the AI tools.'], ['redundant', 'bị cắt giảm (việc làm)', 'Some roles became redundant.'], ['productivity', 'năng suất', 'AI may raise productivity.'], ['reskill', 'đào tạo lại', 'Workers need to reskill.']],
  4: [['single-use', 'dùng một lần', 'Single-use bags are banned.'], ['biodegradable', 'phân hủy sinh học', 'Biodegradable packaging is costly.'], ['refill', 'nạp lại', 'Refill shops reduce waste.'], ['landfill', 'bãi chôn lấp', 'Most plastic ends up in landfill.'], ['incentive', 'ưu đãi, động lực', 'Deposits are an incentive to return bottles.']],
};

/** Teacher comments by weak criterion (Vietnamese UI language, as a real teacher would write). */
export const COMMENTS = {
  TA: 'Chưa trả lời đủ các phần của đề, bài còn ngắn so với yêu cầu.',
  CC: 'Bố cục chưa rõ, thiếu từ nối giữa các ý và các đoạn.',
  'LR.writing': 'Từ vựng còn đơn giản, lặp từ nhiều (good, big, very important).',
  'GRA.writing': 'Sai thì động từ và hòa hợp chủ ngữ - động từ khá nhiều.',
  FC: 'Còn ngập ngừng nhiều, câu trả lời ngắn, chưa phát triển ý.',
  'LR.speaking': 'Thiếu từ vựng theo chủ đề, hay dùng lại từ đơn giản.',
  'GRA.speaking': 'Chủ yếu câu đơn, sai thì quá khứ khi kể chuyện.',
  P: 'Phát âm đuôi -s/-ed và trọng âm từ chưa rõ.',
  good: 'Bài làm ổn, ý rõ ràng. Tiếp tục giữ phong độ nhé.',
};
