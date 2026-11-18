# FCM Credentials Setup Guide for Vaani Push Notifications

This guide outlines the step-by-step process for configuring **Firebase Cloud Messaging (FCM) V1 Service Account Credentials** in Expo for both **Vaani Admin** (`com.vaani.admin`) and **Vaani Caller** (`com.vaani.caller`).

---

## 1. Push Notification Architecture

```
+------------------------------------+
|  Django Backend (Production)       |
|  https://vaaniapp.co.in            |
+-----------------+------------------+
                  |
                  v (HTTPS POST with ExponentPushToken)
+-----------------+------------------+
|  Expo Push Service Gateway         |
|  https://exp.host/--/api/v2/push/  |
+-----------------+------------------+
                  |
                  v (FCM HTTP v1 API authorized via Service Account Key)
+-----------------+------------------+
|  Google Firebase Cloud Messaging   |
|  Project: vaani-53c0e              |
+-----------------+------------------+
                  |
                  v
+-----------------+------------------+
|  Android Device                    |
|  - com.vaani.admin                 |
|  - com.vaani.caller                |
+------------------------------------+
```

---

## 2. Root Cause Analysis (Why Setup is Needed)

- **Caller App (`com.vaani.caller`)**: Push delivery succeeds because Expo already had credentials configured for package `com.vaani.caller`.
- **Admin App (`com.vaani.admin`)**: Because `com.vaani.admin` is a distinct application ID, Expo requires the FCM V1 service account key to be linked to `com.vaani.admin`. Without this, Expo returns:
  > *"Unable to retrieve the FCM server key for the recipient's app. Make sure you have provided a server key as directed by the Expo FCM documentation."*

---

## 3. Pre-existing Credentials in Codebase

All required files are already generated and present in the project directory:

| Credential / Artifact | Location / Value | Description |
| :--- | :--- | :--- |
| **Service Account JSON** | `E:\react\caller-app\vaani-53c0e-firebase-adminsdk-fbsvc-bce329bbc4.json` | Google Cloud Service Account with Firebase Admin SDK privileges |
| **Firebase Project ID** | `vaani-53c0e` | Firebase project identifier |
| **Firebase Project Number** | `64399029854` | Project number |
| **Service Account Email** | `firebase-adminsdk-fbsvc@vaani-53c0e.iam.gserviceaccount.com` | Service account identity |
| **Google Services Config** | `E:\react\caller-app\google-services.json` | Contains client definitions for `com.vaani.admin`, `com.vaani.caller`, `com.vaani.caller.dev` |
| **Expo Account** | `ranadhir_das` | Owner account on Expo Application Services (EAS) |
| **Expo Project Slug** | `vaani` | Canonical EAS project slug |
| **Expo Project ID** | `a7be21eb-1991-4ae0-ad6d-b71b01d8aa87` | EAS Project UUID |

---

## 4. Step-by-Step Configuration

### Method A: Expo Web Dashboard (Recommended & Fast)

1. Open your browser and navigate to the Expo Credentials page:
   **https://expo.dev/accounts/ranadhir_das/projects/vaani/credentials**
2. In the credentials list, locate the **Android** section.
3. If `com.vaani.admin` is listed, click on it. If not, click **Add Application Identifier** (or **Select Application Identifier**) and enter:
   ```
   com.vaani.admin
   ```
4. Scroll to **Server Credentials** -> **FCM V1 service account key** (or **Google Service Account Key**).
5. Click **Add / Upload FCM V1 service account key**.
6. When prompted to select a file, upload:
   ```
   E:\react\caller-app\vaani-53c0e-firebase-adminsdk-fbsvc-bce329bbc4.json
   ```
7. Click **Save** or **Submit**.
8. Verify that the status shows **Configured** with service account email:
   `firebase-adminsdk-fbsvc@vaani-53c0e.iam.gserviceaccount.com`.

---

### Method B: EAS CLI (Terminal)

If you prefer using the command line:

1. Open PowerShell and navigate to the project directory:
   ```powershell
   cd E:\react\caller-app
   ```
2. Run the EAS credentials manager:
   ```powershell
   npx eas-cli credentials
   ```
3. Follow the interactive prompts carefully:
   - **Select platform**: Choose `Android`
   - **Which build profile do you want to configure?**: Choose `production` (or `development`)
   - **What do you want to do?**:
     > [!WARNING]
     > DO NOT select `credentials.json` (that is for Android Keystore app-signing keys).
     > Instead, choose:
     > **`Push Notifications: Manage your FCM credentials`** (or **`Google Service Account: Manage Google Service Account Key for FCM V1`**)
   - **Action**: Choose **`Upload a Google Service Account Key`** (or **`Set up Google Service Account Key`**)
   - **Path**: Enter `./vaani-53c0e-firebase-adminsdk-fbsvc-bce329bbc4.json`
4. The CLI will upload and encrypt the key into your Expo project credentials. You will see:
   ```
   Push Notifications (FCM V1): Google Service Account Key For FCM V1  
     Service Account: firebase-adminsdk-fbsvc@vaani-53c0e.iam.gserviceaccount.com
   ```

---

## 5. Verification & Testing

Once uploaded, you can verify push delivery immediately without rebuilding the APK:

### 1. Verification via Expo Push Tool (Online)
1. Go to **https://expo.dev/notifications**
2. In **Expo Push Token (recipient)**, paste the admin device's token (e.g. `ExponentPushToken[...]`).
3. Set:
   - **Title**: `Test Admin Alert`
   - **Body**: `This is a test notification for Vaani Admin.`
   - **Data (JSON)**: `{"type": "ATTENDANCE_CORRECTION"}`
4. Click **Send Notification**.
5. The notification will appear instantly on the admin device and tapping it will open the Attendance Corrections screen.

### 2. Verification via Django Backend (Production)
Run a quick test via the Django shell on production:

```python
from apps.accounts.models import User
from apps.accounts.push_notifications import send_push_to_user

admin = User.objects.filter(role__in=['ADMIN', 'SUPER_ADMIN'], is_active=True).first()
result = send_push_to_user(
    admin,
    title="FCM Test: Vaani Admin",
    body="Push delivery is successfully configured for com.vaani.admin!",
    data={"type": "LEAVE_REQUEST"}
)
print("Push Result:", result)
```
Expected output:
```json
{"success": true, "status": "ok"}
```

---

## 6. Supported Admin Push Triggers in Production

The following events automatically dispatch push notifications to all active Admins and Managers:

| Event | Notification Type | Trigger Action | Destination in App |
| :--- | :--- | :--- | :--- |
| **Employee Leave Request** | `LEAVE_REQUEST` | Employee submits leave request | `/admin/notifications?tab=leaves` |
| **Attendance Correction** | `ATTENDANCE_CORRECTION` | Employee submits shift/punch discrepancy claim | `/admin/notifications?tab=attendance` |
| **Pending Lead Intake** | `PENDING_LEAD` | Unassigned lead arrives via website intake or manual creation | `/admin/notifications?tab=leads` |

---

## 7. Security Best Practices

> [!IMPORTANT]
> - Never commit `vaani-53c0e-firebase-adminsdk-fbsvc-bce329bbc4.json` to public repositories.
> - Ensure `.gitignore` includes `*firebase-adminsdk*.json` and `credentials.json`.
> - If credentials ever need rotation, generate a new Service Account Key in Google Cloud Console (`IAM & Admin > Service Accounts > firebase-adminsdk-fbsvc > Keys`) and upload the new JSON to Expo.
