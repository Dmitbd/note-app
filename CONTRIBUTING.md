# Разработка и выпуски Android

[Страница приложения](README.md) · [История версий](CHANGELOG.md) · [Сборки](https://github.com/Dmitbd/note-app/actions/workflows/android.yml) · [Все выпуски](https://github.com/Dmitbd/note-app/releases)

## Рабочее окружение

Используйте Node.js 24, pnpm 11.25.0, JDK 17 и Android SDK. Задайте `JAVA_HOME` и `ANDROID_HOME`. На Windows удобен короткий путь к рабочему каталогу. Для проверки и публикации APK нужен PowerShell 7.4 или новее.

~~~sh
npm install -g pnpm@11.25.0
sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "build-tools;36.0.0" "ndk;27.1.12297006" "cmake;3.22.1"
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm test
pnpm run prepareAndroid
~~~

`check` собирает локальный редактор и запускает строгую проверку TypeScript. Для тестов используются временные базы SQLite и искусственные данные. Проект Android генерируется из `app.json`, `modules/` и `scripts/native.mjs`. Сгенерированные файлы в Git не входят.

В Linux и macOS выполните из корня проекта следующие команды.

~~~sh
cd android
bash gradlew --max-workers=2 :app:assembleRelease
~~~

В Windows используйте `./gradlew.bat --max-workers=2 :app:assembleRelease` из каталога `android`. Без параметров подписи результатом будет `android/app/build/outputs/apk/release/app-release-unsigned.apk`. Его нельзя установить до подписания. Готовый к установке пакет опубликован в [Releases](https://github.com/Dmitbd/note-app/releases/latest).

## Изменения через Git

1. Обновите `main` и создайте отдельную ветку, например `git switch -c feature/search`.
2. Внесите изменения, добавьте тест и напишите короткий пункт для пользователя в разделе `[Unreleased]` файла [CHANGELOG.md](CHANGELOG.md).
3. Запустите `pnpm run check` и `pnpm test`. Проверьте изменённые действия и отмену на эмуляторе. Отправьте ветку и создайте pull request в `main`.
4. После проверки объедините изменения. GitHub Actions проверяет зависимые пакеты, версию, типы, тесты и генерацию проекта на каждом pull request и обновлении `main`.

## Новый выпуск

Версия имеет вид `X.Y.Z`. Увеличивайте Z для исправлений, Y для новых функций и X при несовместимых изменениях. Номер Android `versionCode` всегда растёт. Для следующего исправления после 1.0.0 подготовьте в ветке выпуска следующие изменения.

~~~sh
git switch main
git pull --ff-only
git switch -c release/1.0.1
pnpm run bump 1.0.1
pnpm run check
pnpm test
git add app.json package.json CHANGELOG.md
git commit -m "Выпуск 1.0.1"
git push -u origin release/1.0.1
~~~

`bump` переносит записи из `[Unreleased]` под новую дату, синхронизирует две версии и увеличивает `versionCode`. Проверьте дату и текст, объедините ветку через pull request и обновите локальную `main`.

### Сборка и публикация владельцем

На машине владельца нужны Git, GitHub CLI с доступом к репозиторию, PowerShell 7.4+ и Build Tools 37.0.0. Передайте процессу путь к постоянному хранилищу выпуска в `NOTES_KEY` и пароль через `NOTES_PASSWORD` из защищённого хранилища. Псевдоним ключа — `notes`. Никогда не записывайте эти значения в репозиторий. Замена ключа лишит пользователей возможности обновить приложение поверх установленной версии.

~~~sh
git switch main
git pull --ff-only
pnpm run release
~~~

Команда проверяет чистое дерево и соответствие `origin/main`, создаёт тег `vX.Y.Z` и отправляет его в GitHub. [GitHub Actions](.github/workflows/android.yml) проверяет совпадение тега с версией, собирает обе архитектуры и проверяет APK без доступа к ключу. Для проверки без выпуска можно запустить **Actions → Android → Run workflow**.

Локальный сценарий дожидается успешного завершения сборки тега, скачивает соответствующий артефакт и подписывает его на машине владельца. Он сверяет сертификат, версию, архитектуры, манифест и выравнивание. В GitHub Releases публикуются `Notes-release.apk`, контрольная сумма и описание из журнала. Git хранит исходники и теги. Сборочный артефакт без подписи доступен 14 дней.

Для проверки собранного кандидата до публикации запустите `pnpm run release -PrepareOnly`. Проверьте APK из `dist/vX.Y.Z/` на эмуляторах с Android 11 и актуальной версией Android, включая обновление, перезапуск, сохранение, черновики и перенос файла. Для передачи проверенного файла запустите `pnpm run release -Apk путь-к-файлу`. Используйте этот вариант для уже протестированной подписанной сборки той же версии. Повторный запуск принимает тег только на том же коммите. Опубликованные выпуски не перезаписываются.

Для исправления уже опубликованной версии выпустите новую версию с большим номером. Старые APK остаются на страницах соответствующих тегов.

## Страница приложения

GitHub Pages публикует только `docs/` из `main`. Кнопка скачивания всегда ведёт на APK последнего стабильного выпуска. При обновлении снимков используйте искусственные данные и проверяйте страницу вместе с README.

Справка по [запуску процессов GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [GitHub Releases](https://docs.github.com/en/rest/releases/releases) и [подписи APK](https://developer.android.com/tools/apksigner).
