# DAST Platform · Public HTTPS header assessment

The dashboard accepts public HTTPS addresses one at a time. Node.js serves the dashboard and makes one HTTP HEAD request to the requested page. Reports cover HTTPS reachability, HTTP status, HSTS, Content Security Policy, MIME sniffing protection, and Referrer Policy. The URL entered in the report is the URL the backend checked.

The checker uses public DNS addresses and validates TLS. The request uses port 443 without cookies or credentials. Query strings and fragments are omitted. If a site redirects, open that address separately and submit the final HTTPS URL. Responses such as HTTP 403 and 405 are displayed with their status and a note that header checks could not be completed.

## Deploy from the browser

1. Extract this ZIP. Create a repository under your GitHub organization named `dast-public-header-check`.
2. Use **Add file → Upload files** to put all five extracted files directly in the repository root. Commit the upload.
3. In Render, choose **New → Web Service**, connect your GitHub account, and select the new repository.
4. Select **Node** as the runtime. Use `npm ci` for **Build Command** and `npm start` for **Start Command**. Leave **Root Directory** empty. If asked for a health check path, use `/health`.
5. Create the service and open its `.onrender.com` address. The dashboard is served at the root. Paste a public HTTPS page URL and click **Run assessment**. Select an export after the report appears.

This setup serves the interface and API at the same address. It uses the `PORT` value supplied by the host.

## Optional · keep using the organization’s GitHub Pages link

After your Render deployment works, upload this bundle’s `index.html` in place of the existing file in your Pages repository. In GitHub’s editor, find `const API_ORIGIN = "";` and put your Render service’s HTTPS origin between the quotes. Copy only the scheme and hostname, without a path. Commit the change and wait for the Pages redeployment. The backend permits the organization’s GitHub Pages origin, `https://dast-project-team.github.io`.

Reports saved at one site address stay in that browser’s storage for that address.
