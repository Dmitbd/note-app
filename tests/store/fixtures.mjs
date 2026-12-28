/** Synthetic JSON archives used by the storage integration tests. */
const folder = (id, title, parentId = null) => ({ id, parentId, title });
const sheet = (id, title, text, folderId = null) => ({
  id, folderId, title, mode: 'sheet', autoTitle: true, html: '<h1>' + title + '</h1><p>' + text + '</p>',
});
const builder = (id, title, folderId, ...blocks) => ({ id, folderId, title, mode: 'builder', blocks });
const list = (title, items, options = {}) => ({
  id: 'list', type: 'list', title, checkboxes: true, color: 'none',
  items: items.map((item, i) => ({ id: 'item' + i, ...item })), ...options,
});
const col = (id, name, type, width = 'auto') => ({ id, name, type, width });
const table = (columns, rows, pinFirst = false) => ({
  id: 'table', type: 'table', color: 'none', pinFirst, columns,
  rows: rows.map((values, i) => ({ id: 'row' + i, values })),
});
const doc = (notes, folders = [], cardOrder) =>
  JSON.stringify({ format: 'quiet-notes', version: 1, folders, notes, cardOrder });

const menuFolders = [
  folder('sport', 'Спорт'), folder('gym', 'Тренировки', 'sport'),
  folder('food', 'Еда'), folder('breakfast', 'Завтраки', 'food'),
];
const menuNotes = [
  builder('training', 'Тренировка', 'gym',
    { id: 'intro', type: 'text', color: 'blue', text: 'Начало занятия в 18:30',
      html: '<p>Начало занятия в <strong>18:30</strong></p>' },
    list('Взять с собой', [{ text: 'Бутылка воды', detail: 'Минеральная', link: 'https://example.org/water',
      date: '2024-02-29', rating: 4 }, { text: 'Полотенце' }]),
    table([col('name','Упражнение','text'),col('reps','Повторы','number'),col('sets','Сеты','number')],
      [{name:'Приседания',reps:12,sets:2},{name:'Выпады',reps:10,sets:3},{name:'Тяга',reps:8,sets:3}])),
  sheet('back', 'Спина', 'Тяга гантели, три подхода.', 'gym'),
  sheet('legs', 'Ноги', 'Десять выпадов, три подхода.', 'gym'),
  builder('pasta', 'Паста с грибами', 'food',
    list('Ингредиенты', [{ text:'Паста', checked:true, detail:'200 г' },
      { text:'Грибы', detail:'150 г' }, { text:'Сливки', detail:'100 мл' }], {details:true})),
  sheet('omelette', 'Омлет', 'Яйца и молоко.', 'breakfast'),
];

function trainingTables(size) {
  const columns = [
    col('name','Упражнение','text','wide'),col('reps','Повторы','number'),col('done','Готово','checkbox'),
    col('date','Дата','date'),col('score','Оценка','rating'),col('link','Источник','link'),
    col('set','Сеты','number'),col('rest','Пауза','number'),col('weight','Вес','number'),
    col('time','Время','text'),col('memo','Заметка','text'),col('final','Финиш','checkbox'),
  ];
  const rows = Array.from({length:size}, (_,i) => ({
    name:'Подход '+(i+1), reps:i+1, done:false, date:'2024-02-29', score: i % 5 + 1,
    link:'https://example.org/test/'+(i+1), set:3, rest:60, weight:i%2 ? 0 : -2.5,
    time:'18:30', memo:i === size-1 ? 'Последняя строка' : '', final:false,
  }));
  return builder('table' + size, 'Таблица ' + size, null, table(columns, rows, true));
}

export function fixtures() {
  const routes = doc([...menuNotes, sheet('trip', 'Поездка', 'Выезд в 09:00', 'trips'),
    sheet('thoughts', 'Мысли', 'Собрать рюкзак и проверить прогноз.')],
    [...menuFolders, folder('trips','Поездки'),folder('empty','Резерв')], [0,3,5,6,1,2,4]);
  const film = builder('film', 'Фильмы в дорогу','cinema',
    list('Смотреть', [
      {text:'Маршрут', checked:true, rating:4, detail:'Скрытая подсказка', link:'https://example.org/route?day=1'},
      {text:'Маяк', checked:false, rating:3, link:'не адрес'},
    ], {rating:true, links:true}));
  const trash = doc([film, sheet('museum','План','В субботу музей.'),sheet('lake','План','В воскресенье озеро.'),
    sheet('match1','Билет','Вагон 12.'),sheet('match2','Билет','Вагон 12.'),
    sheet('pack','Чемодан','Две пары обуви.','packing'),
    sheet('long','Очень длинное название заметки о путешествии по лесным тропинкам и горным маршрутам до водопада',
      'Водоём у подножия.')],
  [folder('packing','Сборы'),folder('cinema','Видео','packing'),folder('backup','Сборы (2)')]);
  const extra = Array.from({length:100}, (_,i) => sheet('path'+i,
    i === 0 ? 'Байкал' : 'Маршрут '+(i+1), 'Остановка '+(i+1), 'paths'));
  const allFolders = [...menuFolders,folder('travel','Путешествия'),folder('paths','Маршруты','travel'),
    folder('spare','Запасной путь','travel')];
  const padding = 'Здесь проходит испытание переноса коллекции. '.repeat(27);
  const large = Array.from({length:1010}, (_,i) => sheet('n'+i,
    i === 63 || i === 64 ? 'Два билета' : 'Запись '+String(i+1).padStart(4,'0'), padding, 'large'));
  large[0] = sheet('n0','Начало','Проверка первой строки.</p><p>'+padding.repeat(8),'large');
  large[1009] = sheet('n1009','Конец','Контрольная точка 1010.','large');
  const corrupt = trainingTables(1);
  corrupt.blocks[0].rows[0].values.date = '2023-02-29';
  return new Map([
    ['01-routes.json', routes],
    ['02-trash.json', trash],
    ['03-seed.json', doc(menuNotes,menuFolders)],
    ['04-import.json', doc([...menuNotes,...extra],allFolders)],
    ['05-invalid.json', doc([...menuNotes,...extra.slice(0,99),corrupt],allFolders)],
    ['06-tables.json', doc([trainingTables(100),trainingTables(1000)])],
    ['07-large.json', doc(large,[folder('large','Большой набор')])],
  ]);
}
