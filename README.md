# InPost UK Delivery Photo

A Firefox add-on that shows the delivery photo on the [InPost UK tracking page](https://inpost.co.uk/tracking).

InPost takes a photo of each home delivery, but the website shows it only in the InPost app. This add-on puts the photo on the tracking page, so you do not need the app.

This project is not affiliated with InPost.

## Use

1. Open the tracking page of a delivered parcel.
2. Click **Log in to InPost to see the photo here**.
3. Log in, or create an account, on InPost's own login page. The login tab closes by itself.
4. If the add-on asks for the delivery postcode, enter it. The add-on then adds the parcel to your InPost account.

Click **Log out of InPost** under the photo to delete the login from Firefox.

Firefox turns add-ons off in private windows by default. To use the add-on there, open `about:addons`, select the add-on, and set **Run in Private Windows** to **Allow**.

## Install

The add-on needs Firefox 140 or later, or Firefox for Android 142 or later. Version 1.0.4 works on both.

Download the signed `.xpi` file from the [Releases page](https://github.com/Mihey-Matev/inpost-browser-delivery-proof-photo/releases). Mozilla has signed this file, so Firefox keeps the add-on after a restart. The add-on does not update itself. To update it, install the new `.xpi` file in the same way.

### Desktop

1. Open `about:addons`.
2. Click the gear icon, then **Install Add-on From File**.
3. Select the `.xpi` file and confirm.

### Android

1. Save the `.xpi` file on the phone.
2. In Firefox, open **Settings**, then **About Firefox**.
3. Tap the Firefox logo five times. This turns on a hidden menu.
4. Go back to **Settings** and tap **Install extension from file**.
5. Select the `.xpi` file and confirm.

If the option does not appear, update Firefox and try again.

### Run from source

1. In desktop Firefox, open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and select `plugin/src/manifest.json`.

Firefox removes a temporary add-on when it closes.

## Privacy

- The add-on contacts InPost's servers only. It has no analytics.
- It sends your InPost login tokens, the parcel number, a random device ID and, if InPost needs it, the delivery postcode.
- It never sees an InPost password. You type that on InPost's page.
- For a Google login, it passes Google's reply on to InPost's login page and does not store the reply.
- It stores the InPost access token and refresh token in the Firefox profile, without encryption.

## Limits

The add-on uses the private API of the InPost app and the client ID of that app. InPost does not document this API, and can change or block it at any time. Check InPost's terms before you use the add-on.

## Test

The tests need Node.js 22 and Firefox. They run the add-on in a headless Firefox with a throwaway profile, against a mock InPost server.

```sh
node test/test.mjs
node test/test.mjs private
```

The second command runs the same tests in a private window.

## Build a package

```sh
cd plugin/src
zip ../inpost-delivery-photo.zip *
```

## Licence

[GNU Affero General Public License v3.0](LICENSE)
