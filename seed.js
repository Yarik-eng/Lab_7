'use strict';

const { createHash, randomBytes, scryptSync } = require('node:crypto');
const { MongoClient, ObjectId } = require('mongodb');
const { ensureIndexes } = require('./server');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?directConnection=true';
const DATABASE_NAME = process.env.BLOG_DB || 'blog_system_lab7';
const SEED_KEY = 'lab-07';
const DEMO_PASSWORD = process.env.LAB_DEMO_PASSWORD || 'Lab7-demo-pass!';

if (DEMO_PASSWORD.length < 12) {
  throw new Error('LAB_DEMO_PASSWORD має містити щонайменше 12 символів.');
}

// Стабільні ID дають змогу повторно засіювати ті самі сутності без дублікатів.
function stableId(key) {
  return new ObjectId(createHash('sha256').update(key).digest('hex').slice(0, 24));
}

function makeUsers() {
  const accounts = [
    ['admin', 'Олена Коваль', 'Адміністраторка спільноти. Стежить за якістю матеріалів і комфортним обговоренням.'],
    ['olha_bondar', 'Ольга Бондар', 'Модераторка технічної спільноти, цікавиться освітою та культурою відкритих даних.'],
    ['gerik', 'Ярослав Мерчук', 'Розробник і автор матеріалів про архітектуру вебзастосунків та роботу з даними.'],
    ['andrii_melnyk', 'Андрій Мельник', 'Backend-розробник. Пише про API, моделювання даних і продуктивність сервісів.'],
    ['marta_koval', 'Марта Коваль', 'Frontend-розробниця, досліджує доступність і сучасні можливості браузера.'],
    ['bohdan_shevchenko', 'Богдан Шевченко', 'DevOps-інженер. Автоматизує збірки, розгортання та спостережуваність сервісів.'],
    ['iryna_bondar', 'Ірина Бондар', 'Data scientist. Працює з оцінюванням моделей і якістю даних у виробничих системах.'],
    ['maksym_kravets', 'Максим Кравець', 'Інженер хмарної платформи, цікавиться надійністю й ефективністю інфраструктури.'],
    ['sofia_tkach', 'Софія Ткач', 'UX-дослідниця. Допомагає командам перевіряти гіпотези й покращувати цифрові продукти.'],
    ['dmytro_levchenko', 'Дмитро Левченко', 'Архітектор програмного забезпечення. Ділиться досвідом роботи з великими кодовими базами.'],
    ['reader', 'Софія Левченко', 'Читає про розробку, ставить запитання та ділиться власним досвідом.'],
    ['anna_petryk', 'Анна Петрик', 'QA-інженерка, цікавиться тестуванням API та якістю користувацьких сценаріїв.'],
    ['taras_marchuk', 'Тарас Марчук', 'Мобільний розробник. Працює з офлайн-сценаріями й синхронізацією даних.'],
    ['nazar_klymenko', 'Назар Клименко', 'Веброзробник, розвиває внутрішні інструменти для невеликих продуктових команд.'],
    ['uliana_savchuk', 'Уляна Савчук', 'Студентка ІПЗ. Вивчає бази даних, проєктування API та вебдоступність.'],
    ['roman_boyko', 'Роман Бойко', 'Працює з хмарними сервісами та інструментами автоматизації розробки.'],
    ['kateryna_hnatiuk', 'Катерина Гнатюк', 'Аналітикиня продукту, досліджує метрики та поведінку користувачів.'],
    ['vladyslav_danyliuk', 'Владислав Данилюк', 'Розробник-початківець. Практикується у створенні надійних серверних застосунків.'],
    ['yuliia_kovalchuk', 'Юлія Ковальчук', 'Дизайнерка цифрових продуктів, приділяє увагу зрозумілим і доступним інтерфейсам.'],
    ['artem_rybak', 'Артем Рибак', 'Цікавиться кібербезпекою та відповідальною розробкою вебсервісів.']
  ];

  return accounts.map(([username, fullName, bio], index) => {
    const number = index + 1;
    // Усі демоакаунти мають стабільні ролі, щоб приклади й тести були повторюваними.
    const role = number <= 2 ? 'admin' : number <= 10 ? 'author' : 'reader';
    const salt = randomBytes(16).toString('hex');
    return {
      _id: stableId(`user:${number}`),
      seed_key: `${SEED_KEY}:user:${number}`,
      username,
      email: `${username}@example.test`,
      password_hash: `scrypt$${salt}$${scryptSync(DEMO_PASSWORD, salt, 64).toString('hex')}`,
      role,
      profile: {
        full_name: fullName,
        bio,
        avatar_url: `https://api.dicebear.com/9.x/avataaars/svg?seed=${username}`,
        website: null
      },
      statistics: { posts_count: 0, comments_count: 0 },
      created_at: new Date(Date.UTC(2026, 0, 1 + number)),
      last_login: null,
      status: 'active'
    };
  });
}

function makeCategories() {
  // Порядок категорій відповідає тематичним наборам статей у makePosts().
  const definitions = [
    ['Веброзробка', 'web-development', 'HTML, CSS та вебплатформи.'],
    ['Мобільні застосунки', 'mobile-apps', 'Розробка мобільних продуктів.'],
    ['Бази даних', 'databases', 'Реляційні та документні сховища.'],
    ['DevOps', 'devops', 'Автоматизація, CI/CD та інфраструктура.'],
    ['Штучний інтелект', 'artificial-intelligence', 'Машинне навчання та AI.'],
    ['Хмарні технології', 'cloud', 'Хмарні платформи та сервіси.'],
    ['Безпека', 'security', 'Захист застосунків і даних.'],
    ['UX/UI', 'ux-ui', 'Дизайн і дослідження інтерфейсів.'],
    ['Архітектура ПЗ', 'software-architecture', 'Архітектурні рішення та патерни.'],
    ['Тестування', 'testing', 'Автоматизація та якість програм.']
  ];

  return definitions.map(([name, slug, description], index) => ({
    _id: stableId(`category:${slug}`),
    seed_key: `${SEED_KEY}:category:${slug}`,
    name,
    slug,
    description,
    parent_id: null,
    statistics: { posts_count: 0 },
    created_at: new Date(Date.UTC(2026, 0, index + 1))
  }));
}

function makePosts(users, categories) {
  const authors = users.filter(user => user.role === 'author');
  // Кожна тема має п'ять заголовків і текстів, щоб 50 постів не виглядали копіями.
  const articles = [
    {
      titles: [
        'Доступний вебінтерфейс: перевірка з клавіатури',
        'Семантична HTML-розмітка на практиці',
        'Контрастність кольорів: як перевірити інтерфейс',
        'Доступні форми: підказки та повідомлення про помилки',
        'Як додати доступність до процесу розробки'
      ],
      excerpts: [
        'Як пройти основний сценарій сторінки без миші й не втратити фокус.',
        'Чому правильні HTML-елементи спрощують навігацію та допомагають скринрідерам.',
        'Практична перевірка тексту, кнопок і станів фокуса на достатній контраст.',
        'Підказки, пов’язані з полями, і зрозуміле пояснення помилок форми.',
        'Невеликі регулярні перевірки доступності замість великого аудиту перед релізом.'
      ],
      tags: ['javascript', 'web'],
      content: 'Доступність починається не з окремого режиму, а з базових рішень у розмітці та взаємодії. Коли сторінкою можна користуватися клавіатурою, її структура зрозуміла скринрідеру, а помилки описані словами, сервіс стає передбачуванішим для всіх.',
      details: [
        'Починаємо з послідовного переходу клавішею Tab, перевіряємо видимий фокус і повернення фокуса після закриття діалогового вікна.',
        'Заголовки, списки й кнопки мають відповідати своєму призначенню; це дає допоміжним технологіям навігацію без додаткових підказок.',
        'Перевірте контраст тексту й станів керування, а не лише кольори основного макета. Колір не повинен бути єдиним способом передати помилку.',
        'Пов’яжіть поле з його назвою та помилкою, збережіть введене значення після невдалої відправки й переведіть фокус до першої проблеми.',
        'Додайте короткий список перевірок до код-рев’ю та тестуйте найважливіший користувацький сценарій перед кожним релізом.'
      ],
      comments: [
        'Перевірка всіх дій клавіатурою часто знаходить проблеми ще до автоматизованого аудиту.',
        'Дуже доречне нагадування про фокус після закриття модального вікна — у нас саме там була помилка.',
        'Додали підписи до полів замість placeholder-ів, і форму стало зрозуміліше проходити.',
        'Було б цікаво побачити приклад перевірки цього сценарію зі скринрідером.',
        'Погоджуюся: контраст треба дивитися і для стану фокуса, а не лише для звичайного тексту.'
      ]
    },
    {
      titles: [
        'Офлайн-режим: що залишити доступним без мережі',
        'Синхронізація змін після відновлення з’єднання',
        'Черга запитів у мобільному застосунку',
        'Як розв’язувати конфлікти офлайн-редагування',
        'Кеш мобільних даних без застарілих сюрпризів'
      ],
      excerpts: [
        'Визначаємо, які екрани й дані справді потрібні користувачеві офлайн.',
        'Надійно передаємо локальні зміни, коли телефон знову виходить у мережу.',
        'Повторні запити, порядок операцій і відображення стану синхронізації.',
        'Що показати, коли один запис змінили на двох пристроях.',
        'Строк актуальності, оновлення й очищення локального сховища.'
      ],
      tags: ['mobile', 'offline'],
      content: 'Мобільне з’єднання може зникнути саме під час важливої дії. Офлайн-режим варто проєктувати навколо того, що людина може прочитати або змінити без мережі, як застосунок збереже зміни та як повідомить про їхню синхронізацію.',
      details: [
        'Не кожен екран має працювати офлайн. Почніть із часто потрібних даних, часу їхнього оновлення та зрозумілого позначення кешованого вмісту.',
        'Зберігайте локальні зміни окремо від серверної копії та надсилайте їх після відновлення мережі з повторною перевіркою результату.',
        'Черга має переживати перезапуск застосунку, не губити порядок залежних операцій і не показувати успішну синхронізацію до відповіді сервера.',
        'Для конфліктів визначте правило на рівні продукту: запропонуйте вибір користувачу або покажіть, яка версія збережена й чому.',
        'Вкажіть, коли дані було оновлено, обмежте розмір кешу й передбачте очищення чутливої інформації після виходу з акаунта.'
      ],
      comments: [
        'Індикатор часу останнього оновлення зняв багато запитань у служби підтримки.',
        'У черзі важливо також зберігати ідентифікатор операції, щоб повторна відправка не створювала дублікат.',
        'Ми залишили читання доступним офлайн, а редагування позначаємо як очікуване — користувачам це зрозуміло.',
        'Цікавий пункт про конфлікти: автоматично перезаписувати останньою версією справді не завжди правильно.',
        'Хотілося б окремий розбір тестування синхронізації при повільній і нестабільній мережі.'
      ]
    },
    {
      titles: [
        'MongoDB: складений індекс для стрічки публікацій',
        'Як читати explain для повільного запиту',
        'Фільтри, сортування й порядок полів індексу',
        'Повнотекстовий пошук у колекції статей',
        'Перевірка індексу на реальних шаблонах запитів'
      ],
      excerpts: [
        'Підбираємо індекс під фільтр опублікованих записів і сортування за датою.',
        'Знаходимо різницю між кількістю прочитаних документів і результатів.',
        'Розбираємо, як послідовність ключів впливає на типові запити.',
        'Пошук за заголовком і текстом та обмеження мовного аналізу.',
        'Перевіряємо план виконання на пошукових сценаріях блогу.'
      ],
      tags: ['mongodb', 'nosql'],
      content: 'Індекс корисний тоді, коли відповідає конкретному запиту застосунку. Для стрічки публікацій важливо врахувати фільтр за статусом, сортування за датою та стабільний додатковий ключ, а результат перевірити через explain.',
      details: [
        'Почніть із запиту, який найчастіше виконується: рівність за статусом, далі дата публікації та унікальний ключ для стабільного сортування.',
        'У плані виконання порівняйте examinedKeys і examinedDocs з кількістю повернених записів; високий розрив підказує, що фільтр варто переглянути.',
        'Для складеного індексу порядок полів має значення. Враховуйте умови рівності та сортування, а не додавайте поля навмання.',
        'Text index підтримує пошук за кількома полями, але не замінює повнотекстову систему з українським стемінгом і релевантністю.',
        'Перевірте індекс на запитах із реальними параметрами й обсягом; кожен додатковий індекс також збільшує вартість запису.'
      ],
      comments: [
        'Приклад із рівністю за статусом і сортуванням за датою добре пояснює порядок полів.',
        'На нашій колекції explain показав значно більше examinedDocs, ніж повернених записів — допоміг перегляд фільтра.',
        'Дякую за застереження про індекси: ми якраз прибрали кілька дубльованих.',
        'Чи плануєте окремо порівняти text index із Atlas Search для українського тексту?',
        'Додавання _id до сортування прибрало нестабільний порядок на сусідніх сторінках.'
      ]
    },
    {
      titles: [
        'Надійне розгортання Node.js сервісу',
        'Перевірки CI перед злиттям змін',
        'Як підготувати безпечний відкат релізу',
        'Конфігурація застосунку без секретів у коді',
        'Спостережуваний pipeline для невеликої команди'
      ],
      excerpts: [
        'Послідовність перевірок від коміту до запуску нової версії.',
        'Які тести запускати автоматично до злиття pull request.',
        'План відновлення попередньої версії без поспішних ручних змін.',
        'Змінні середовища й окреме керування обліковими даними.',
        'Логи та метрики, які допомагають оцінити результат розгортання.'
      ],
      tags: ['docker', 'deployment'],
      content: 'Реліз — це керована зміна, а не одноразова команда на сервері. Перед розгортанням перевіряються код і артефакт збірки, після нього — здоров’я сервісу; у команди має бути зрозумілий шлях повернення до попередньої версії.',
      details: [
        'Зберігайте однаковий артефакт між середовищами, запускайте перевірки автоматично й фіксуйте, яка версія зараз обслуговує трафік.',
        'Почніть із швидких перевірок форматування та модульних тестів, а інтеграційні сценарії запускайте на ізольованій базі.',
        'Перед релізом визначте критерії відкату, перевірте сумісність схеми даних і переконайтеся, що попередній артефакт доступний.',
        'Секрети передавайте через змінні середовища або сховище секретів; не записуйте їх у репозиторій чи журнали CI.',
        'Після розгортання перевіряйте health endpoint, частоту помилок і затримки, а не лише успішний статус pipeline.'
      ],
      comments: [
        'Health check після релізу корисний, але ми ще додали перевірку відповіді основного API.',
        'Окреме сховище секретів зменшило кількість ручних кроків у нашому pipeline.',
        'Добре підкреслено сумісність схеми: відкат коду не допоможе, якщо міграція незворотна.',
        'Ми запускаємо інтеграційні тести з окремою тимчасовою базою — це прибрало залежність від локального стану.',
        'Було б цікаво почитати про поступове розгортання для сервісів без простою.'
      ]
    },
    {
      titles: [
        'Як оцінити модель до запуску у виробництво',
        'Вибір метрики для задачі класифікації',
        'Моніторинг якості моделі після релізу',
        'Як помітити зсув даних у потоці запитів',
        'Відтворюване оцінювання експерименту з ML'
      ],
      excerpts: [
        'Відокремлюємо оцінювання моделі від даних, на яких вона навчалася.',
        'Точність не завжди показує, чи корисна модель для продукту.',
        'Метрики сервісу й моделі разом допомагають побачити деградацію.',
        'Порівнюємо розподіли вхідних даних і шукаємо зміни в реальному трафіку.',
        'Фіксуємо версію даних, конфігурацію та критерії експерименту.'
      ],
      tags: ['python', 'ai'],
      content: 'Високий результат на навчальній вибірці ще не означає, що модель працюватиме в реальному продукті. Оцінювання має відповідати ціні помилки, спиратися на відкладені дані й продовжуватися після запуску.',
      details: [
        'Розділіть навчальні, валідаційні та тестові дані до налаштування моделі, щоб оцінка не підлаштовувалася під відомі приклади.',
        'Для незбалансованих класів дивіться на precision, recall та матрицю помилок, а поріг рішення узгоджуйте з бізнес-процесом.',
        'Відстежуйте зміну розподілу входів, затримку відповіді й результат після появи підтверджених міток.',
        'Зсув даних не завжди одразу знижує метрику; зберігайте агреговану статистику й порівнюйте її з базовим періодом.',
        'Запишіть версію датасету, фіксовані параметри та метрики, щоб команда могла повторити й перевірити експеримент.'
      ],
      comments: [
        'Для нашої задачі recall виявився важливішим за загальну accuracy — гарний приклад.',
        'Дякую за акцент на відкладених мітках: без них складно оцінити якість після запуску.',
        'Ми зберігаємо агрегати входів, не записуючи персональні дані, і це допомагає помітити зсув.',
        'Було б корисно побачити приклад вибору порога для різної ціни хибнопозитивної відповіді.',
        'Фіксація версії даних справді допомогла нам відтворити попередній експеримент.'
      ]
    },
    {
      titles: [
        'Метрики, які допомагають підтримувати хмарний сервіс',
        'Як пов’язати логи одного запиту між сервісами',
        'Алерти за впливом на користувача',
        'Діагностика зростання затримки API',
        'Що перевірити після зміни інфраструктури'
      ],
      excerpts: [
        'Починаємо з доступності, затримки, помилок і насичення ресурсів.',
        'Ідентифікатор запиту спрощує пошук події в розподілених логах.',
        'Сигнали мають показувати проблему, а не кожне коротке коливання.',
        'Розкладаємо час відповіді на складові й шукаємо вузьке місце.',
        'Перевіряємо сервісні метрики та залежності після зміни конфігурації.'
      ],
      tags: ['cloud', 'devops'],
      content: 'Сервіс може бути формально доступним, але повільно відповідати користувачам або втрачати частину запитів. Спостережуваність поєднує метрики, структуровані журнали та корисні сигнали, щоб команда швидко локалізувала причину.',
      details: [
        'Відстежуйте частку успішних запитів, затримку на перцентилях і насичення CPU, пам’яті та пулів з’єднань.',
        'Додавайте кореляційний ідентифікатор до логів на кожному кроці, але не записуйте токени чи інші секрети.',
        'Алерт має мати власника, вплив на користувача й наступну дію; короткі безпечні коливання не повинні будити команду.',
        'Порівняйте час у черзі, обробці застосунком і залежностях, перш ніж збільшувати ресурси навмання.',
        'Після зміни інфраструктури перевірте не лише доступність, а й помилки, затримку та відновлення після короткого збою.'
      ],
      comments: [
        'Кореляційний ID дуже допоміг під час пошуку повільного запиту через кілька сервісів.',
        'Ми прибрали алерт на кожен короткий сплеск і замінили його сигналом за часткою помилок.',
        'Дякую за нагадування про секрети в логах — це варто додати до код-рев’ю.',
        'Розкладання часу на чергу, застосунок і базу швидко показало наше вузьке місце.',
        'Які метрики ви вважаєте найкориснішими для невеликого сервісу без окремої SRE-команди?'
      ]
    },
    {
      titles: [
        'Перевірка вхідних даних у REST API',
        'Авторизація на рівні ресурсу, а не кнопки',
        'Безпечне зберігання сесій вебзастосунку',
        'Як не розкривати зайві дані у відповіді API',
        'Захист форми від повторних і некоректних запитів'
      ],
      excerpts: [
        'Перевіряємо типи, межі й обов’язкові поля до роботи з базою.',
        'Сервер має перевірити, кому належить ресурс і яка роль може його змінити.',
        'Токен сесії та пароль мають зберігатися й передаватися з належним захистом.',
        'Повертаємо клієнту лише ті поля, які потрібні для цього сценарію.',
        'Обмеження розміру, повторів і небезпечних значень починається на сервері.'
      ],
      tags: ['security', 'owasp'],
      content: 'Клієнтський інтерфейс допомагає користувачу, але не є межею безпеки. Сервер самостійно перевіряє вхідні дані, особу, права доступу й допустимий розмір запиту, а у відповіді не повертає зайві відомості.',
      details: [
        'Перевірте тип, довжину та формат кожного поля на сервері; відхиляйте некоректне значення до запиту до бази даних.',
        'Прихована кнопка не захищає маршрут: для кожної зміни сервер перевіряє сесію, роль і право на конкретний ресурс.',
        'Зберігайте лише хеш токена сесії, використовуйте HttpOnly cookie та встановлюйте обмежений час дії.',
        'Формуйте відповідь із явного переліку публічних полів, щоб випадково не віддати хеш пароля чи службові метадані.',
        'Обмежте розмір JSON, обробляйте повторні запити передбачувано та повертайте зрозумілий код помилки.'
      ],
      comments: [
        'Прихована кнопка справді не замінює перевірку ролі в самому маршруті.',
        'Явний перелік публічних полів уберіг нас від випадкового повернення службового об’єкта користувача.',
        'Для форм із повторною відправкою ще допомагає ключ ідемпотентності.',
        'Добре, що згадали про розмір тіла запиту — великі payload-и легко не помітити.',
        'Було б цікаво побачити приклад тесту, який перевіряє доступ до чужого ресурсу.'
      ]
    },
    {
      titles: [
        'Інтерв’ю з користувачами перед редизайном',
        'Як перевірити, чи зрозуміла навігація сайту',
        'Прототип форми: спостереження за першим проходженням',
        'Доступні підписи й повідомлення в інтерфейсі',
        'Як відрізнити побажання від проблеми користувача'
      ],
      excerpts: [
        'Питання про реальний досвід допомагають побачити потреби, а не підказувати відповіді.',
        'Невеликий тест навігації показує, чи знаходять люди потрібний розділ.',
        'Спостерігаємо, де люди зупиняються під час заповнення форми.',
        'Перевіряємо назви, повідомлення про помилки та читабельність без контексту.',
        'Фіксуємо поведінку й контекст, а не лише ідеї щодо готового рішення.'
      ],
      tags: ['design', 'ux'],
      content: 'Коротка розмова й спостереження за конкретним завданням часто показують більше, ніж запитання «чи подобається вам дизайн». Важливо не підказувати рішення, а фіксувати, що людина очікує, де вагається і як завершує сценарій.',
      details: [
        'Просіть згадати останній конкретний випадок, коли людина виконувала таке завдання, і уточнюйте контекст.',
        'Дайте учаснику ціль, але не пояснюйте, де натискати; фіксуйте перші очікування та момент, де виникла пауза.',
        'Не виправляйте прототип під час проходження. Після завершення запитайте, що було найменш зрозумілим і чому.',
        'Покажіть назви полів і помилки без попереднього пояснення; перевірте, чи людина правильно розуміє наступну дію.',
        'Одна пропозиція не завжди є доказом потреби. Порівняйте спостереження кількох учасників і сформулюйте проблему.'
      ],
      comments: [
        'Фраза «покажіть останній раз, коли ви це робили» дає набагато конкретніші відповіді.',
        'На тесті форми ми побачили, що люди не помічали повідомлення нижче поля.',
        'Дякую за пораду не підказувати — це справді змінює результат спостереження.',
        'Зручно фіксувати не лише помилку, а й очікування людини перед нею.',
        'Чи є у вас шаблон нотаток для короткого модерованого тесту?'
      ]
    },
    {
      titles: [
        'Як розділити HTTP-маршрути й доменну логіку',
        'Межі модулів у сервісі, що швидко зростає',
        'Спільні типи даних без залежності всіх від усіх',
        'Коли винести логіку з контролера',
        'Структура Node.js проєкту для простішого тестування'
      ],
      excerpts: [
        'Перевірка запиту, бізнес-правила й збереження даних мають різні ролі.',
        'Ознаки того, що кілька обов’язків уже ускладнюють зміни.',
        'Залежності між модулями мають бути явними й односторонніми.',
        'Контролер простіше читати, коли він координує, а не реалізує всю логіку.',
        'Межі, які дозволяють тестувати правила без запуску HTTP-сервера.'
      ],
      tags: ['nodejs', 'architecture'],
      content: 'Структура проєкту має допомагати знаходити відповідальність, а не приховувати її за надмірною кількістю шарів. HTTP-рівень працює з протоколом, доменна логіка — з правилами, а адаптер сховища — з конкретною базою.',
      details: [
        'Залиште в маршруті перевірку HTTP-входу й перетворення відповіді, а правила створення сутності винесіть у функцію, яку можна перевірити окремо.',
        'Якщо зміна одного модуля змушує переписувати багато не пов’язаних файлів, перегляньте напрямок залежностей.',
        'Спільні типи й контракти мають описувати межу, а не давати кожному модулю доступ до внутрішніх деталей сусіда.',
        'Виносьте логіку тоді, коли її можна назвати окремою відповідальністю або коли її потрібно повторно використати.',
        'Тестуйте доменні правила без мережі, а HTTP-інтеграцію — окремим набором сценаріїв.'
      ],
      comments: [
        'Такий поділ зробив наші модульні тести швидшими й простішими.',
        'Погоджуюся, що інтерфейси заради інтерфейсів лише ускладнюють навігацію.',
        'У нас контролер виріс через бізнес-умови — винесення їх у сервіс допомогло.',
        'Було б корисно побачити маленький приклад структури каталогу для цього підходу.',
        'Особливо важливий напрямок залежностей, коли проєкт переходить на інше сховище.'
      ]
    },
    {
      titles: [
        'Перевірка REST API на межових значеннях',
        'Інтеграційний тест зі справжньою тестовою базою',
        'Як перевірити права доступу HTTP-маршруту',
        'Надійне очищення даних після тесту API',
        'Перевірка помилкових відповідей і валідації'
      ],
      excerpts: [
        'Порожні поля, максимальна довжина й некоректні ідентифікатори мають чітку відповідь.',
        'Перевіряємо взаємодію HTTP, бізнес-логіки та сховища в окремому середовищі.',
        'Порівнюємо доступ гостя, читача, автора й адміністратора.',
        'Очищення тимчасової бази має працювати навіть після помилки тесту.',
        'Перевіряємо, що API повертає передбачувані статуси й корисні повідомлення.'
      ],
      tags: ['testing', 'api'],
      content: 'Перевірка API має охоплювати не лише успішний запит. Важливо побачити, як маршрут поводиться без сесії, з чужим ресурсом, некоректним полем і повторною дією, а також не залишати тестові записи в основній базі.',
      details: [
        'Перевірте порожній текст, межі довжини, неправильний тип та невалідний ID; кожен випадок має повертати очікуваний код.',
        'Запускайте інтеграційний сценарій на тимчасовій базі з реальним валідатором і приберіть її у блоці finally.',
        'Перевірте однакову операцію для гостя, читача та автора, щоб виявити маршрут, який покладається лише на клієнтський інтерфейс.',
        'Очищайте лише записи, створені тестом, або використовуйте окрему базу з унікальною назвою для кожного запуску.',
        'Переконайтеся, що помилка валідації не виглядає успішною відповіддю й не приховує причину від клієнта.'
      ],
      comments: [
        'Окрема база на процес зекономила нам час на прибиранні між запусками.',
        'Перевірка ролей на одному маршруті знайшла проблему, яку не було видно через UI.',
        'Корисно перевіряти ще й повідомлення про помилку, а не тільки статус 400.',
        'Ми винесли прибирання в finally, тож помилка тесту більше не залишає записи.',
        'Для повторних запитів додали окремий сценарій — він виявив дублювання запису.'
      ]
    }
  ];
  const cities = [
    ['Луцьк', 25.3254, 50.7472],
    ['Рівне', 26.2516, 50.6199],
    ['Львів', 24.0297, 49.8397],
    ['Київ', 30.5234, 50.4501],
    ['Тернопіль', 25.5948, 49.5535]
  ];

  return Array.from({ length: 50 }, (_, index) => {
    const number = index + 1;
    const author = authors[index % authors.length];
    const category = categories[index % categories.length];
    const article = articles[index % articles.length];
    const city = cities[index % cities.length];
    const edition = Math.floor(index / articles.length) + 1;
    const createdAt = new Date(Date.UTC(2026, 0, 1 + (index * 3) % 300, 10 + index % 10));
    const commentCount = 4 + index % 5;
    // Кількість, автори й дати змінюються за індексом, тож результат відтворюваний.
    const comments = Array.from({ length: commentCount }, (_, commentIndex) => {
      const commentNumber = commentIndex + 1;
      const authorUser = users[(index + commentIndex + 10) % users.length];
      return {
        comment_id: stableId(`comment:${number}:${commentNumber}`),
        seed_key: `${SEED_KEY}:comment:${number}:${commentNumber}`,
        // Четвертий коментар кожного поста демонструє відповідь на перший.
        parent_comment_id: commentNumber === 4 ? stableId(`comment:${number}:1`) : null,
        author: { user_id: authorUser._id, username: authorUser.username },
        text: article.comments[(edition + commentNumber - 2) % article.comments.length],
        created_at: new Date(createdAt.getTime() + commentNumber * 3600000),
        status: 'approved',
        likes: (number + commentNumber) % 11
      };
    });

    const reactions = [];
    for (let reactionIndex = 0; reactionIndex < number % 5; reactionIndex++) {
      reactions.push({
        user_id: users[(number + reactionIndex) % users.length]._id,
        type: reactionIndex === 0 && number % 2 === 0 ? 'dislike' : 'like'
      });
    }
    const likes = reactions.filter(reaction => reaction.type === 'like').length;
    const dislikes = reactions.length - likes;

    return {
      _id: stableId(`post:${number}`),
      seed_key: `${SEED_KEY}:post:${number}`,
      title: article.titles[edition - 1],
      slug: `article-${String(number).padStart(3, '0')}-${category.slug}`,
      content: `${article.content}\n\n${article.details[edition - 1]}`,
      excerpt: article.excerpts[edition - 1],
      author: {
        user_id: author._id,
        username: author.username,
        avatar_url: author.profile.avatar_url
      },
      category: {
        category_id: category._id,
        name: category.name,
        slug: category.slug
      },
      tags: article.tags,
      featured_image: `https://picsum.photos/seed/lab7-post-${number}/800/400`,
      status: 'published',
      comments,
      reactions,
      statistics: {
        views: 80 + (number * 47) % 1800,
        likes,
        dislikes,
        comments_count: comments.length
      },
      version: 1,
      versions: [],
      location: {
        // GeoJSON зберігає координати в порядку [довгота, широта].
        type: 'Point',
        coordinates: [city[1], city[2]]
      },
      location_name: city[0],
      created_at: createdAt,
      updated_at: createdAt,
      published_at: createdAt
    };
  });
}

function makeNotifications(posts) {
  return posts.slice(0, 15).map((post, index) => ({
    _id: stableId(`notification:${index + 1}`),
    seed_key: `${SEED_KEY}:notification:${index + 1}`,
    user_id: post.author.user_id,
    type: 'new_comment',
    post_id: post._id,
    comment_id: post.comments[0].comment_id,
    message: `Новий коментар до статті «${post.title}»`,
    read_at: index % 3 === 0 ? null : new Date(post.created_at.getTime() + 86400000),
    created_at: new Date(post.created_at.getTime() + 3600000)
  }));
}

async function ensureCollection(db, name, validator) {
  const existing = await db.listCollections({ name }, { nameOnly: true }).hasNext();
  if (existing) {
    // Для наявної колекції оновлюємо validator, не видаляючи дані.
    await db.command({
      collMod: name,
      validator: { $jsonSchema: validator },
      validationLevel: 'strict',
      validationAction: 'error'
    });
  } else {
    await db.createCollection(name, {
      validator: { $jsonSchema: validator },
      validationLevel: 'strict',
      validationAction: 'error'
    });
  }
}

async function ensureSchema(db) {
  // Перевірка виконується самою MongoDB, тож захищає також записи не з цього API.
  await ensureCollection(db, 'users', {
    bsonType: 'object',
    required: ['username', 'email', 'password_hash', 'role', 'created_at', 'status'],
    properties: {
      username: { bsonType: 'string', minLength: 3, maxLength: 30 },
      email: { bsonType: 'string', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
      password_hash: { bsonType: 'string', minLength: 60 },
      role: { enum: ['admin', 'author', 'reader'] },
      status: { enum: ['active', 'suspended', 'deleted'] },
      created_at: { bsonType: 'date' },
      profile: { bsonType: 'object' },
      author_request: {
        bsonType: 'object',
        required: ['status', 'reason', 'created_at'],
        properties: {
          status: { enum: ['pending', 'approved', 'rejected'] },
          reason: { bsonType: 'string', minLength: 20, maxLength: 1000 },
          created_at: { bsonType: 'date' },
          resolved_at: { bsonType: 'date' },
          resolved_by: { bsonType: 'objectId' }
        }
      }
    }
  });
  await ensureCollection(db, 'categories', {
    bsonType: 'object',
    required: ['name', 'slug', 'created_at'],
    properties: {
      name: { bsonType: 'string', minLength: 2, maxLength: 50 },
      slug: { bsonType: 'string', pattern: '^[a-z0-9-]+$' },
      description: { bsonType: 'string' },
      created_at: { bsonType: 'date' }
    }
  });
  await ensureCollection(db, 'posts', {
    bsonType: 'object',
    required: ['title', 'slug', 'content', 'author', 'category', 'status', 'created_at'],
    properties: {
      title: { bsonType: 'string', minLength: 3, maxLength: 200 },
      slug: { bsonType: 'string', pattern: '^[a-z0-9-]+$' },
      content: { bsonType: 'string', minLength: 100 },
      status: { enum: ['draft', 'published', 'blocked', 'archived'] },
      created_at: { bsonType: 'date' },
      author: {
        bsonType: 'object',
        required: ['user_id', 'username'],
        properties: {
          user_id: { bsonType: 'objectId' },
          username: { bsonType: 'string' }
        }
      },
      category: {
        bsonType: 'object',
        required: ['category_id', 'name', 'slug'],
        properties: {
          category_id: { bsonType: 'objectId' },
          name: { bsonType: 'string' },
          slug: { bsonType: 'string' }
        }
      },
      tags: { bsonType: 'array', items: { bsonType: 'string' } },
      comments: {
        bsonType: 'array',
        items: {
          bsonType: 'object',
          required: ['comment_id', 'author', 'text', 'created_at', 'status'],
          properties: {
            comment_id: { bsonType: 'objectId' },
            parent_comment_id: { bsonType: ['objectId', 'null'] },
            text: { bsonType: 'string', minLength: 3, maxLength: 1000 },
            created_at: { bsonType: 'date' },
            status: { enum: ['pending', 'approved', 'rejected'] }
          }
        }
      },
      location: { bsonType: 'object' }
    }
  });
  await ensureCollection(db, 'notifications', {
    bsonType: 'object',
    required: ['user_id', 'type', 'message', 'created_at'],
    properties: {
      user_id: { bsonType: 'objectId' },
      type: { enum: ['new_comment'] },
      message: { bsonType: 'string', minLength: 1 },
      created_at: { bsonType: 'date' },
      read_at: { bsonType: ['date', 'null'] }
    }
  });
  await ensureCollection(db, 'sessions', {
    bsonType: 'object',
    required: ['user_id', 'token_hash', 'created_at', 'expires_at'],
    properties: {
      user_id: { bsonType: 'objectId' },
      token_hash: { bsonType: 'string', pattern: '^[a-f0-9]{64}$' },
      created_at: { bsonType: 'date' },
      expires_at: { bsonType: 'date' }
    }
  });
}

async function replaceSeeded(collection, documents) {
  if (!documents.length) {
    return;
  }
  // Upsert за seed_key оновлює лише записи цього скрипту й залишає сторонні документи недоторканими.
  await collection.bulkWrite(documents.map(document => ({
    replaceOne: {
      filter: { seed_key: document.seed_key },
      replacement: document,
      upsert: true
    }
  })), { ordered: true });
}

async function replaceSeededPosts(collection, documents) {
  // Для наявних seed-постів оновлюємо демовміст, не стираючи дії реальних користувачів.
  for (const document of documents) {
    const existing = await collection.findOne({ seed_key: document.seed_key });
    if (!existing) {
      await collection.insertOne(document);
      continue;
    }

    // Стабільні ID дозволяють замінити старі seed-коментарі й відрізнити їх від користувацьких.
    const generatedCommentIds = new Set(document.comments.map(comment => comment.comment_id.toHexString()));
    const existingComments = existing.comments || [];
    const previousSeededComments = new Map(
      existingComments
        .filter(comment => generatedCommentIds.has(comment.comment_id.toHexString()))
        .map(comment => [comment.comment_id.toHexString(), comment])
    );
    const seededComments = document.comments.map(comment => {
      const previous = previousSeededComments.get(comment.comment_id.toHexString());
      return previous
        ? { ...comment, status: previous.status, likes: previous.likes }
        : comment;
    });
    const userComments = existingComments.filter(comment =>
      !generatedCommentIds.has(comment.comment_id.toHexString()) &&
      !comment.seed_key?.startsWith(`${SEED_KEY}:comment:`)
    );
    const comments = [...seededComments, ...userComments];
    const reactions = existing.reactions || document.reactions;
    // Перераховуємо лічильники збережених масивів і залишаємо перегляди з наявного документа.
    const statistics = {
      ...document.statistics,
      ...existing.statistics,
      likes: reactions.filter(reaction => reaction.type === 'like').length,
      dislikes: reactions.filter(reaction => reaction.type === 'dislike').length,
      comments_count: comments.length
    };

    await collection.replaceOne({ _id: existing._id }, {
      ...existing,
      ...document,
      status: existing.status,
      comments,
      reactions,
      statistics,
      version: existing.version ?? document.version,
      versions: existing.versions ?? document.versions
    });
  }
}

async function seedDatabase(db) {
  await ensureSchema(db);
  await ensureIndexes(db);

  const users = makeUsers();
  const categories = makeCategories();
  const posts = makePosts(users, categories);
  const notifications = makeNotifications(posts);

  await replaceSeeded(db.collection('users'), users);
  await replaceSeeded(db.collection('categories'), categories);
  await replaceSeededPosts(db.collection('posts'), posts);
  await replaceSeeded(db.collection('notifications'), notifications);

  // Після оновлення лічильники перераховуються з фактичних документів, тож повторний запуск лишається ідемпотентним.
  await db.collection('users').updateMany({}, {
    $set: { 'statistics.posts_count': 0, 'statistics.comments_count': 0 }
  });
  await db.collection('categories').updateMany({}, { $set: { 'statistics.posts_count': 0 } });

  const authorCounts = await db.collection('posts').aggregate([
    { $match: { status: 'published' } },
    { $group: { _id: '$author.user_id', count: { $sum: 1 } } }
  ]).toArray();
  for (const authorCount of authorCounts) {
    await db.collection('users').updateOne(
      { _id: authorCount._id },
      { $set: { 'statistics.posts_count': authorCount.count } }
    );
  }

  const categoryCounts = await db.collection('posts').aggregate([
    { $match: { status: 'published' } },
    { $group: { _id: '$category.category_id', count: { $sum: 1 } } }
  ]).toArray();
  for (const categoryCount of categoryCounts) {
    await db.collection('categories').updateOne(
      { _id: categoryCount._id },
      { $set: { 'statistics.posts_count': categoryCount.count } }
    );
  }

  const commentCounts = await db.collection('posts').aggregate([
    { $unwind: '$comments' },
    { $group: { _id: '$comments.author.user_id', count: { $sum: 1 } } }
  ]).toArray();
  for (const commentCount of commentCounts) {
    await db.collection('users').updateOne(
      { _id: commentCount._id },
      { $set: { 'statistics.comments_count': commentCount.count } }
    );
  }

  return {
    users: await db.collection('users').countDocuments({ seed_key: { $regex: `^${SEED_KEY}:user:` } }),
    categories: await db.collection('categories').countDocuments({ seed_key: { $regex: `^${SEED_KEY}:category:` } }),
    posts: await db.collection('posts').countDocuments({ seed_key: { $regex: `^${SEED_KEY}:post:` } }),
    comments: await db.collection('posts').aggregate([
      { $match: { seed_key: { $regex: `^${SEED_KEY}:post:` } } },
      { $unwind: '$comments' },
      { $count: 'total' }
    ]).toArray().then(result => result[0]?.total || 0),
    notifications: await db.collection('notifications').countDocuments({ seed_key: { $regex: `^${SEED_KEY}:notification:` } })
  };
}

async function main() {
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const result = await seedDatabase(client.db(DATABASE_NAME));
    console.log(`Дані лабораторної записані в базу ${DATABASE_NAME}:`);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Не вдалося заповнити базу:', error);
    process.exitCode = 1;
  });
}

module.exports = { makeCategories, makePosts, makeUsers, seedDatabase, stableId };
