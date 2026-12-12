<?php
/**
 * Plugin Name: gmAdmin
 * Description: Sign in with gmAdmin, and roles and accounts in step with gmAdmin. A must-use plugin: installed, kept up to date and set up by gmAdmin's WordPress recipe.
 * Version: 1.1.0
 * Author: gmAdmin
 * License: MIT
 */
if (!defined('ABSPATH')) {
    exit;
}

/**
 * The settings gmAdmin set (the option gmadmin_settings, never shown on the website): secret (signs what gmAdmin and
 * this site send each other), site, gmadmin (gmAdmin's address seen from here), issuer and issuer_internal,
 * client_id, client_secret, managed (the WordPress roles gmAdmin gives), and signin, roles and accounts (on or off)
 */
function gmadmin_settings() {
    $s = get_option('gmadmin_settings', array());
    if (is_string($s)) $s = json_decode($s, true);
    return is_array($s) ? $s : array();
}

/**
 * gmAdmin's address as people's browsers reach it (its OpenID issuer). Asked of gmAdmin itself (at the address this
 * site reaches it at) and kept for 5 minutes, so it stays right when gmAdmin's address changes; the address gmAdmin
 * gave at setup otherwise.
 */
function gmadmin_issuer() {
    $s = gmadmin_settings();
    $cached = get_transient('gmadmin_issuer');
    if (is_string($cached) && $cached !== '') return $cached;
    $issuer = $s['issuer'] ?? '';
    if (!empty($s['issuer_internal'])) {
        $res = wp_remote_get(rtrim($s['issuer_internal'], '/') . '/.well-known/openid-configuration', array('timeout' => 5));
        if (!is_wp_error($res) && wp_remote_retrieve_response_code($res) === 200) {
            $d = json_decode(wp_remote_retrieve_body($res), true);
            if (!empty($d['issuer']) && is_string($d['issuer'])) $issuer = rtrim($d['issuer'], '/');
        }
    }
    set_transient('gmadmin_issuer', $issuer, 5 * MINUTE_IN_SECONDS);
    return $issuer;
}

/** Checks a request signed by gmAdmin (X-GmAdmin-Signature: sha256=<HMAC of the body>) */
function gmadmin_signed(WP_REST_Request $req) {
    $s = gmadmin_settings();
    if (empty($s['secret'])) return false;
    $sig = (string) $req->get_header('x_gmadmin_signature');
    $want = 'sha256=' . hash_hmac('sha256', $req->get_body(), $s['secret']);
    return hash_equals($want, $sig);
}

/** The WordPress user of a gmAdmin account: by its gmAdmin id, else its email (made when missing) */
function gmadmin_user_for($u, $make = true) {
    $found = get_users(array('meta_key' => 'gmadmin_uuid', 'meta_value' => $u['uuid'], 'number' => 1));
    if ($found) return $found[0];
    if (!empty($u['email'])) {
        $by = get_user_by('email', $u['email']);
        if ($by) {
            gmadmin_link($by->ID, $u['uuid']);
            return $by;
        }
    }
    if (!$make) return null;
    $login = sanitize_user($u['username'], true);
    if (username_exists($login)) $login .= '-' . substr($u['uuid'], 0, 6);
    $GLOBALS['gmadmin_making_user'] = true;
    $id = wp_insert_user(array('user_login' => $login, 'user_email' => $u['email'] ?? '', 'user_pass' => wp_generate_password(32), 'display_name' => $u['username'], 'role' => ''));
    $GLOBALS['gmadmin_making_user'] = false;
    if (is_wp_error($id)) return null;
    gmadmin_link($id, $u['uuid']);
    return get_user_by('id', $id);
}

/** Marks a WordPress user as a gmAdmin account's, so "Sign in with gmAdmin" finds the same user */
function gmadmin_link($id, $uuid) {
    update_user_meta($id, 'gmadmin_uuid', $uuid);
    update_user_meta($id, 'openid-connect-generic-subject-identity', $uuid);
}

/** Gives a user exactly the WordPress roles gmAdmin's roles give (only roles gmAdmin manages are added or taken) */
function gmadmin_apply_roles($user, $roles, $managed) {
    if (!$user) return;
    $roles = array_values(array_filter((array) $roles, 'is_string'));
    foreach ((array) $managed as $r) {
        if (!in_array($r, $roles, true) && in_array($r, (array) $user->roles, true)) $user->remove_role($r);
    }
    foreach ($roles as $r) {
        if (get_role($r) && !in_array($r, (array) $user->roles, true)) $user->add_role($r);
    }
}

add_action('rest_api_init', function () {
    // gmAdmin: someone's roles changed
    register_rest_route('gmadmin/v1', '/roles', array(
        'methods' => 'POST',
        'permission_callback' => 'gmadmin_signed',
        'callback' => function (WP_REST_Request $req) {
            $s = gmadmin_settings();
            if (empty($s['roles'])) return array('ok' => true, 'skipped' => 'roles are not in step here');
            $b = json_decode($req->get_body(), true);
            if (!is_array($b) || empty($b['user']['uuid'])) return new WP_Error('bad', 'No user.', array('status' => 400));
            $user = gmadmin_user_for($b['user'], !empty($b['roles']));
            gmadmin_apply_roles($user, $b['roles'] ?? array(), $b['managed'] ?? array());
            return array('ok' => true, 'user' => $user ? $user->ID : null);
        },
    ));
    // gmAdmin: the site's address and title (setup, "It is the main website")
    register_rest_route('gmadmin/v1', '/setup', array(
        'methods' => 'POST',
        'permission_callback' => 'gmadmin_signed',
        'callback' => function (WP_REST_Request $req) {
            $b = json_decode($req->get_body(), true);
            if (!empty($b['home'])) {
                update_option('home', esc_url_raw($b['home']));
                update_option('siteurl', esc_url_raw($b['home']));
            }
            if (!empty($b['title'])) update_option('blogname', sanitize_text_field($b['title']));
            return array('ok' => true);
        },
    ));
});

// Sign in with gmAdmin: the OpenID Connect Generic Client plugin (wordpress.org, GPL-2.0+) with gmAdmin's settings
if (!empty(gmadmin_settings()['signin'])) {
    add_filter('openid-connect-generic-settings', function ($settings) {
        $s = gmadmin_settings();
        $settings->login_type = 'button';
        $settings->client_id = $s['client_id'] ?? '';
        $settings->client_secret = $s['client_secret'] ?? '';
        $settings->scope = 'openid profile email roles offline_access';
        $issuer = gmadmin_issuer();
        $settings->endpoint_login = $issuer . '/auth';
        $settings->endpoint_token = ($s['issuer_internal'] ?? $s['issuer'] ?? '') . '/token';
        $settings->endpoint_userinfo = ($s['issuer_internal'] ?? $s['issuer'] ?? '') . '/me';
        $settings->endpoint_jwks = ($s['issuer_internal'] ?? $s['issuer'] ?? '') . '/jwks';
        $settings->endpoint_end_session = $issuer . '/session/end';
        $settings->issuer = $issuer;
        $settings->identity_key = 'preferred_username';
        $settings->nickname_key = 'preferred_username';
        $settings->email_format = '{email}';
        $settings->displayname_format = '{name}';
        $settings->link_existing_users = 1;
        $settings->create_if_does_not_exist = 1;
        $settings->redirect_user_back = 1;
        $settings->enforce_privacy = 0;
        $settings->http_request_timeout = 10;
        // gmAdmin on the same machine is reached at a private address
        $settings->allow_internal_idp = 1;
        return $settings;
    });
    add_filter('openid-connect-generic-login-button-text', function () {
        return 'Sign in with gmAdmin';
    });
    // the sign-in plugin can't be turned off or deleted (WordPress still keeps it up to date)
    $gmadmin_oidc = 'daggerhart-openid-connect-generic/openid-connect-generic.php';
    $gmadmin_keep_on = function ($plugins) use ($gmadmin_oidc) {
        $plugins = is_array($plugins) ? $plugins : array();
        if (file_exists(WP_PLUGIN_DIR . '/' . $gmadmin_oidc) && !in_array($gmadmin_oidc, $plugins, true)) $plugins[] = $gmadmin_oidc;
        return $plugins;
    };
    add_filter('option_active_plugins', $gmadmin_keep_on);
    add_filter('pre_update_option_active_plugins', $gmadmin_keep_on);
    $gmadmin_no_links = function ($actions, $file) use ($gmadmin_oidc) {
        if ($file === $gmadmin_oidc) {
            unset($actions['deactivate'], $actions['delete']);
            $actions['gmadmin'] = '<span>Needed by Sign in with gmAdmin</span>';
        }
        return $actions;
    };
    add_filter('plugin_action_links', $gmadmin_no_links, 99, 2);
    add_filter('network_admin_plugin_action_links', $gmadmin_no_links, 99, 2);
    add_action('delete_plugin', function ($file) use ($gmadmin_oidc) {
        if ($file === $gmadmin_oidc) wp_die('gmAdmin needs this plugin for Sign in with gmAdmin, so it can\'t be deleted.', 403);
    });
    // its gmAdmin id and roles, every time it signs in
    $gmadmin_claim = function ($user, $claim) {
        if (!empty($claim['sub'])) update_user_meta($user->ID, 'gmadmin_uuid', $claim['sub']);
        $s = gmadmin_settings();
        if (!empty($s['roles']) && isset($claim['wp_roles'])) {
            $user = get_user_by('id', $user->ID);
            gmadmin_apply_roles($user, $claim['wp_roles'], $s['managed'] ?? array());
        }
    };
    add_action('openid-connect-generic-update-user-using-current-claim', $gmadmin_claim, 10, 2);
    add_action('openid-connect-generic-user-create', $gmadmin_claim, 10, 2);
}

// Accounts made here the normal way come to gmAdmin (with the User role there)
add_action('user_register', function ($id) {
    $s = gmadmin_settings();
    if (empty($s['accounts']) || empty($s['gmadmin']) || get_user_meta($id, 'gmadmin_uuid', true)) return;
    // made by gmAdmin itself (roles in step), or by signing in with gmAdmin: it has the account already
    if (!empty($GLOBALS['gmadmin_making_user'])) return;
    if (wp_doing_ajax() && isset($_REQUEST['action']) && $_REQUEST['action'] === 'openid-connect-authorize') return;
    $u = get_user_by('id', $id);
    if (!$u) return;
    $body = wp_json_encode(array('username' => $u->user_login, 'email' => $u->user_email, 'site' => $s['client_id'] ?? ''));
    $res = wp_remote_post(rtrim($s['gmadmin'], '/') . '/oidc-sites/account', array(
        'timeout' => 10,
        'headers' => array('Content-Type' => 'application/json', 'X-GmAdmin-Site' => $s['site'] ?? '', 'X-GmAdmin-Signature' => 'sha256=' . hash_hmac('sha256', $body, $s['secret'] ?? '')),
        'body' => $body,
    ));
    if (!is_wp_error($res)) {
        $out = json_decode(wp_remote_retrieve_body($res), true);
        if (!empty($out['uuid'])) gmadmin_link($id, $out['uuid']);
    }
}, 20);
