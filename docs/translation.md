# Translation Support
gmAdmin comes with translations for over 30 languages (from txAdmin) for in-game messages like warnings, kicks, bans and restart notices, and for Discord messages.  


## Custom locales:
If your language is not available, or you want to customize the messages, create a `locale.json` file in the data folder (`/data` in Docker) based on any language file in [the repository](https://github.com/MightyX3N/gmAdmin/tree/main/locale). Then go to the settings and select the "Custom" language option.  
  
The `$meta.humanizer_language` key must be compatible with the library [humanize-duration](https://www.npmjs.com/package/humanize-duration), check their page for a list of compatible languages.


## Contributing:
We need the community help to translate, and keep the translations updated and high-quality.  
For that you will need to:
- Make a custom locale file with the instructions above;
- Name the file using the language code in [this page](https://www.science.co.il/language/Locale-codes.php);
- The `$meta.label` must be the language name in English (eg `Spanish` instead of `Español`);
- If you create a new translation, make sure to add it to `shared/localeMap.ts`, and maintain the alphabetical order;
- Open a [pull request](https://github.com/MightyX3N/gmAdmin/pulls) with a few screenshots showing you tested it in-game.
- An automatic check will run, make sure to read the output in case of any errors.

> [!TIP]
> To quickly test your changes, you can edit the `locale.json` file and then in the settings page click "Save Global Settings" again to see the changes in-game without restarting gmAdmin or the server.

> [!TIP]
> To make sure you didn't miss anything in the locale file, you can download the gmAdmin source code, run `npm i`, move the `locale.json` into the `locale` folder and run `npm run locale:check`. This will tell you about missing or extra keys.
