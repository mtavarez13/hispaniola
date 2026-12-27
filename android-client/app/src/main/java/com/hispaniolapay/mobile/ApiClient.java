package com.hispaniolapay.mobile;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

final class ApiClient {
    private static final String PREFS = "hispaniola_secure_session";
    private final SharedPreferences prefs;

    ApiClient(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    boolean hasSession() {
        return !prefs.getString("refreshToken", "").isEmpty();
    }

    void logout() {
        prefs.edit().clear().apply();
    }

    JSONObject login(String email, String password) throws Exception {
        JSONObject payload = new JSONObject()
                .put("email", email.trim())
                .put("password", password)
                .put("returnSecureToken", true);
        JSONObject response = request(
                "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + BuildConfig.FIREBASE_API_KEY,
                "POST", payload, null, 25000);
        saveTokens(
                response.optString("idToken"),
                response.optString("refreshToken"),
                response.optLong("expiresIn", 3600));
        return response;
    }

    JSONObject loginWithGoogle(String googleIdToken) throws Exception {
        String postBody = "id_token=" + URLEncoder.encode(googleIdToken, "UTF-8") + "&providerId=google.com";
        JSONObject payload = new JSONObject()
                .put("postBody", postBody)
                .put("requestUri", "https://studio-4779362907-870c5.firebaseapp.com/__/auth/handler")
                .put("returnSecureToken", true)
                .put("returnIdpCredential", true);
        JSONObject response = request(
                "https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=" + BuildConfig.FIREBASE_API_KEY,
                "POST", payload, null, 25000);
        saveTokens(response.optString("idToken"), response.optString("refreshToken"), response.optLong("expiresIn", 3600));
        return response;
    }

    JSONObject account() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/account", "GET", null, 25000);
    }

    JSONObject hispaPayOrders() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/hispapay/agents", "GET", null, 25000);
    }
    JSONObject hispaPayBalances() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/hispapay/balances", "GET", null, 25000);
    }
    JSONObject hispaPayExchange(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/hispapay/balances", "POST", payload, 25000);
    }

    JSONObject hispaPayAction(String id, String action, String reference) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/hispapay/agents", "POST", new JSONObject().put("id", id).put("action", action).put("reference", reference), 25000);
    }

    JSONObject updateProfile(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/profile", "PATCH", payload, 25000);
    }

    JSONObject sendRemittance(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/remittances", "POST", payload, 65000);
    }

    JSONObject transferBalance(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/transfers", "POST", payload, 30000);
    }

    JSONObject quoteBalanceTransfer(JSONObject payload) throws Exception {
        payload.put("quoteOnly", true);
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/transfers", "POST", payload, 30000);
    }

    JSONObject redeemBenefits() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/benefits/redeem", "POST", new JSONObject(), 30000);
    }

    JSONObject benefitHistory(String from, String to) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/benefits?from="
                + URLEncoder.encode(from, "UTF-8") + "&to=" + URLEncoder.encode(to, "UTF-8"), "GET", null, 30000);
    }

    JSONObject rechargeProducts() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges?action=products", "GET", null, 30000);
    }

    JSONObject lookupServiceInvoice(int productId, String nic) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges?action=invoice&productId=" + productId
                + "&nic=" + URLEncoder.encode(nic, "UTF-8"), "GET", null, 35000);
    }

    JSONObject lookupDataPlans(int productId, String phone) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges?action=data_plans&productId=" + productId
                + "&phone=" + URLEncoder.encode(phone, "UTF-8"), "GET", null, 35000);
    }

    JSONObject submitRecharge(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges", "POST", payload, 65000);
    }

    JSONObject rechargeHistory() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges?action=my_history", "GET", null, 30000);
    }

    JSONObject cancelRecharge(String transactionId) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/recharges", "DELETE",
                new JSONObject().put("transactionId", transactionId), 45000);
    }

    JSONObject deposits() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/deposits", "GET", null, 25000);
    }

    JSONObject createDeposit(JSONObject payload) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/deposits", "POST", payload, 30000);
    }

    JSONObject notifications() throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/notifications", "GET", null, 25000);
    }

    JSONObject markNotificationsRead(String notificationId) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/notifications", "PATCH",
                new JSONObject().put("notificationId", notificationId == null ? "" : notificationId), 25000);
    }

    JSONObject registerDeviceToken(String token) throws Exception {
        return authorizedRequest(BuildConfig.APP_URL + "/api/mobile/device-token", "POST",
                new JSONObject().put("token", token).put("appVersion", BuildConfig.VERSION_NAME), 25000);
    }

    private JSONObject authorizedRequest(String url, String method, JSONObject payload, int timeout) throws Exception {
        String token = validIdToken();
        try {
            return request(url, method, payload, token, timeout);
        } catch (ApiException error) {
            if (error.statusCode != 401) throw error;
            refresh();
            return request(url, method, payload, prefs.getString("idToken", ""), timeout);
        }
    }

    private String validIdToken() throws Exception {
        String token = prefs.getString("idToken", "");
        long expiresAt = prefs.getLong("expiresAt", 0);
        if (token.isEmpty() || System.currentTimeMillis() > expiresAt - 120000) {
            refresh();
            token = prefs.getString("idToken", "");
        }
        if (token.isEmpty()) throw new ApiException(401, "Inicia sesión nuevamente");
        return token;
    }

    private void refresh() throws Exception {
        String refreshToken = prefs.getString("refreshToken", "");
        if (refreshToken.isEmpty()) throw new ApiException(401, "La sesión venció");

        URL url = new URL("https://securetoken.googleapis.com/v1/token?key=" + BuildConfig.FIREBASE_API_KEY);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(20000);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        String form = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8");
        try (OutputStream output = connection.getOutputStream()) {
            output.write(form.getBytes(StandardCharsets.UTF_8));
        }
        int status = connection.getResponseCode();
        JSONObject response = readJson(connection, status);
        if (status < 200 || status >= 300) {
            throw new ApiException(status, firebaseError(response, "No se pudo renovar la sesión"));
        }
        saveTokens(
                response.optString("id_token"),
                response.optString("refresh_token", refreshToken),
                response.optLong("expires_in", 3600));
    }

    private void saveTokens(String idToken, String refreshToken, long expiresInSeconds) {
        prefs.edit()
                .putString("idToken", idToken)
                .putString("refreshToken", refreshToken)
                .putLong("expiresAt", System.currentTimeMillis() + expiresInSeconds * 1000L)
                .apply();
    }

    private JSONObject request(String target, String method, JSONObject payload, String token, int timeout) throws Exception {
        IOException lastNetworkError = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                return requestOnce(target, method, payload, token, timeout);
            } catch (ApiException error) {
                throw error;
            } catch (IOException error) {
                lastNetworkError = error;
                if (attempt < 2) Thread.sleep(500L * (attempt + 1));
            }
        }
        throw new ApiException(0, "No pudimos establecer una conexión segura. Revisa tu internet e intenta nuevamente.");
    }

    private JSONObject requestOnce(String target, String method, JSONObject payload, String token, int timeout) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(target).openConnection();
        connection.setRequestMethod(method);
        connection.setConnectTimeout(18000);
        connection.setReadTimeout(timeout);
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("User-Agent", "HispaniolaPay-Android/" + BuildConfig.VERSION_NAME);
        if (token != null && !token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
        if (payload != null) {
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream output = connection.getOutputStream()) {
                output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        int status = connection.getResponseCode();
        JSONObject response = readJson(connection, status);
        if (status < 200 || status >= 300 || !response.optBoolean("success", true)) {
            String message = response.optString("error", response.optString("message", "Error del servidor"));
            if (message.isEmpty()) message = "Error HTTP " + status;
            throw new ApiException(status, message, response);
        }
        return response;
    }

    private JSONObject readJson(HttpURLConnection connection, int status) throws Exception {
        InputStream stream = status >= 200 && status < 400 ? connection.getInputStream() : connection.getErrorStream();
        if (stream == null) return new JSONObject();
        StringBuilder body = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) body.append(line);
        }
        if (body.length() == 0) return new JSONObject();
        String raw = body.toString().trim();
        if (!raw.startsWith("{")) {
            throw new ApiException(status, status == 404
                    ? "El servicio solicitado no está disponible. Actualiza la aplicación e intenta nuevamente."
                    : "El servidor devolvió una respuesta no válida. Intenta nuevamente en unos segundos.");
        }
        return new JSONObject(raw);
    }

    private String firebaseError(JSONObject response, String fallback) {
        JSONObject error = response.optJSONObject("error");
        String code = error == null ? "" : error.optString("message");
        if (code.contains("INVALID_LOGIN_CREDENTIALS") || code.contains("INVALID_PASSWORD") || code.contains("EMAIL_NOT_FOUND")) {
            return "Correo o contraseña incorrectos";
        }
        if (code.contains("TOO_MANY_ATTEMPTS")) return "Demasiados intentos. Espera unos minutos";
        return fallback;
    }

    static final class ApiException extends Exception {
        final int statusCode;
        final JSONObject response;

        ApiException(int statusCode, String message) {
            this(statusCode, message, null);
        }

        ApiException(int statusCode, String message, JSONObject response) {
            super(message);
            this.statusCode = statusCode;
            this.response = response;
        }
    }
}
