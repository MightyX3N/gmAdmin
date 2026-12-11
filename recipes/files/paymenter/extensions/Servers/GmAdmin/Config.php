<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Helpers\ExtensionHelper;
use App\Models\Server;

/** The gmAdmin server's settings (Paymenter keeps them, encrypted where they are secret) */
class Config
{
    public static function server(): ?Server
    {
        return Server::where('extension', 'GmAdmin')->first();
    }

    public static function get(string $key, $default = null)
    {
        static $values = null;
        if ($values === null) {
            $values = [];
            $server = self::server();
            if ($server) {
                foreach ($server->settings as $s) {
                    $values[$s->key] = $s->value;
                }
            }
        }

        return $values[$key] ?? $default;
    }

    public static function extension(): ?GmAdmin
    {
        $server = self::server();

        return $server ? ExtensionHelper::getExtension('server', 'GmAdmin', $server->settings) : null;
    }
}
