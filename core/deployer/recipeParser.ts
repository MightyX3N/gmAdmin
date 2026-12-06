const modulename = 'Deployer';
import YAML from 'js-yaml';
import { txEnv } from '@core/globalData';
import { default as untypedRecipeEngine, getRecipeTask } from './recipeEngine.js';
import consoleFactory from '@lib/console.js';
import { RECIPE_DEPLOYER_VERSION } from './index.js'; //FIXME: circular_dependency
const console = consoleFactory(modulename);


//Types
type YamlRecipeTaskType = {
    action: string;
    [key: string]: any;
}
type YamlRecipeType = Partial<{
    $engine: number;
    $minFxVersion: number;
    $onesync: string;
    $steamRequired: boolean;
    $game: string;
    $gameSettings: Record<string, any>;

    name: string;
    author: string;
    description: string;

    variables: Record<string, any>;
    tasks: YamlRecipeTaskType[];
}>;
type ParsedRecipeType = {
    raw: string;
    name: string;
    author: string;
    description: string;
    variables: Record<string, any>; //TODO: define this
    tasks: YamlRecipeTaskType[];
    onesync?: string;
    fxserverMinVersion?: number;
    recipeEngineVersion?: number;
    steamRequired?: boolean;
    requireDBConfig: boolean;
    gameSettings?: Record<string, string | number | boolean>;
    game: string;
}


//FIXME: move to the recipeEngine.js file after typescript migration
type RecipeEngineTask = {
    validate: (task: YamlRecipeTaskType) => boolean;
    run: (options: YamlRecipeTaskType, basePath: string, deployerCtx: unknown) => Promise<void>;
    timeoutSeconds: number;
};
type RecipeEngine = Record<string, RecipeEngineTask>;
const recipeEngine = untypedRecipeEngine as RecipeEngine;


/**
 * Validates a Recipe file
 * FIXME: use Zod for schema validaiton
 */
const recipeParser = (rawRecipe: string) => {
    if (typeof rawRecipe !== 'string') throw new Error('not a string');

    //Loads YAML
    let recipe: YamlRecipeType;
    try {
        recipe = YAML.load(rawRecipe, { schema: YAML.JSON_SCHEMA }) as YamlRecipeType;
    } catch (error) {
        console.verbose.dir(error);
        throw new Error('invalid yaml');
    }

    //Basic validation
    if (typeof recipe !== 'object') throw new Error('invalid YAML, couldn\'t resolve to object');
    if (!Array.isArray(recipe.tasks)) throw new Error('no tasks array found');

    //Preparing output
    const outRecipe: ParsedRecipeType = {
        raw: rawRecipe.trim(),
        name: (recipe.name ?? 'unnamed').trim(),
        author: (recipe.author ?? 'unknown').trim(),
        description: (recipe.description ?? '').trim(),
        variables: {},
        tasks: [],
        requireDBConfig: false,
        game: 'gmod',
    };

    //Checking/parsing meta tag requirements
    //gmAdmin: game settings the recipe wants (gamemode, map, maxPlayers...), applied when the deploy is saved
    //$game picks the game adapter (gmod by default), plugins can add others
    outRecipe.game = 'gmod';
    if (typeof recipe.$game == 'string') {
        if (!txCore.gameAdapters.get(recipe.$game)) {
            throw new Error(`this recipe is for the game "${recipe.$game}", which needs a plugin that adds it`);
        }
        outRecipe.game = recipe.$game;
    }
    if (typeof recipe.$gameSettings == 'object' && recipe.$gameSettings !== null) {
        const settings: Record<string, string | number | boolean> = {};
        for (const [key, value] of Object.entries(recipe.$gameSettings)) {
            if (['string', 'number', 'boolean'].includes(typeof value)) settings[key] = value as any;
        }
        outRecipe.gameSettings = settings;
    }
    if (typeof recipe.$engine == 'number') {
        if (recipe.$engine < RECIPE_DEPLOYER_VERSION) throw new Error(`unsupported '$engine' version ${recipe.$engine}`);
        outRecipe.recipeEngineVersion = recipe.$engine; //NOTE: currently no downstream use
    }
    if (recipe.$steamRequired === true) {
        outRecipe.steamRequired = true;
    }

    //Validate tasks
    if (!Array.isArray(recipe.tasks)) throw new Error('no tasks array found');
    recipe.tasks.forEach((task, index) => {
        if (typeof task.action !== 'string') throw new Error(`[task${index + 1}] no action specified`);
        const taskDef = getRecipeTask(task.action);
        if (!taskDef) throw new Error(`[task${index + 1}] unknown action '${task.action}'`);
        if (!taskDef.validate(task)) throw new Error(`[task${index + 1}:${task.action}] invalid parameters`);
        outRecipe.tasks.push(task);
    });

    //Process inputs
    outRecipe.requireDBConfig = recipe.tasks.some((t) => t.action.includes('database'));
    const protectedVarNames = ['licenseKey', 'dbHost', 'dbUsername', 'dbPassword', 'dbName', 'dbConnection', 'dbPort', 'steam_webApiKey', 'gslt', 'masterSteamId64'];
    if (typeof recipe.variables == 'object' && recipe.variables !== null) {
        const varNames = Object.keys(recipe.variables);
        if (varNames.some((n) => protectedVarNames.includes(n))) {
            throw new Error('One or more of the variables declared in the recipe are not allowed.');
        }
        Object.assign(outRecipe.variables, recipe.variables);
    }

    //Output
    return outRecipe;
};

export default recipeParser;
