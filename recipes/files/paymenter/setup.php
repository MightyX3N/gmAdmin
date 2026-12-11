<?php
// gmAdmin sets up Paymenter (Payments → Install Paymenter): run inside its container with "php", given on the input.
// Its settings, the admin account, gmAdmin's server (extension GmAdmin) with its settings, and the Ko-fi extension.
chdir('/app');
require '/app/vendor/autoload.php';
$app = require '/app/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Helpers\ExtensionHelper;
use App\Models\Extension;
use App\Models\Server;
use App\Models\Setting;
use App\Models\User;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;

$s = json_decode(base64_decode('__SETUP__'), true);

$set = function (string $key, $value) {
    Setting::updateOrCreate(['key' => $key, 'settingable_type' => null, 'settingable_id' => null], ['value' => (string) $value]);
};
$set('company_name', $s['company']);
$set('app_url', rtrim($s['url'], '/'));
$set('default_currency', $s['currency']);
$set('credits_enabled', '1');
$set('credits_auto_use', '1');
$set('credits_on_downgrade', '1');
// accounts come from gmAdmin: no sign-up page and no other sign-in
foreach (['oauth_google', 'oauth_github', 'oauth_discord'] as $k) {
    $set($k, '0');
}
// money is written the same way as in gmAdmin (1,234.50 EUR)
App\Models\Currency::updateOrCreate(['code' => $s['currency']], ['name' => $s['currency'], 'prefix' => '', 'suffix' => ' ' . $s['currency'], 'format' => '1,000.00']);

// the admin (Paymenter's own admin, for its admin page and its own login at /login?local)
$admin = User::where('email', $s['admin']['email'])->first();
if (!$admin) {
    $admin = User::create(['first_name' => $s['admin']['name'], 'last_name' => '', 'email' => $s['admin']['email'], 'password' => $s['admin']['password'], 'role_id' => 1]);
} else {
    $admin->update(['role_id' => 1, 'password' => $s['admin']['password']]);
}
$admin->forceFill(['email_verified_at' => now()])->save();

// gmAdmin's server: its settings (the secret ones encrypted by Paymenter)
$server = Server::where('extension', 'GmAdmin')->first() ?? Server::create(['name' => 'gmAdmin', 'extension' => 'GmAdmin', 'type' => 'server', 'enabled' => true]);
$secret = ['api_key', 'secret', 'client_secret'];
foreach ($s['server'] as $key => $value) {
    $server->settings()->updateOrCreate(
        ['key' => $key, 'settingable_id' => $server->id, 'settingable_type' => $server->getMorphClass()],
        ['type' => 'string', 'value' => (string) $value, 'encrypted' => in_array($key, $secret, true)]
    );
}
ExtensionHelper::runMigrations('extensions/Servers/GmAdmin/database/migrations');

// Ko-fi (an "other" extension): turned on, its settings are filled in by the host in Paymenter's admin
if ($s['kofi']) {
    $kofi = Extension::where('extension', 'Kofi')->first() ?? Extension::create(['name' => 'Ko-fi', 'extension' => 'Kofi', 'type' => 'other', 'enabled' => true]);
    $kofi->update(['enabled' => true]);
    ExtensionHelper::runMigrations('extensions/Others/Kofi/database/migrations');
}

Cache::forget('settings');
Artisan::call('optimize:clear');
echo "gmadmin-setup-done\n";
