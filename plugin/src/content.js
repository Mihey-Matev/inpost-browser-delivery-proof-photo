"use strict";

const BOX_ID = "inpost-photo-box";

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function currentParcel() {
  if (!location.pathname.startsWith("/tracking/result")) {
    return null;
  }
  return new URLSearchParams(location.search).get("parcel_code")?.trim() || null;
}

function findAppLink() {
  return [...document.querySelectorAll('main a[href$="inpost.co.uk/app"]')].find((link) =>
    /photo/i.test(link.textContent)
  );
}

function logoutButton(show) {
  return element("button", {
    type: "button",
    className: "inpost-photo-link",
    textContent: "Log out of InPost",
    onclick: async () => show(await browser.runtime.sendMessage({ type: "logout" })),
  });
}

function createBox(parcel, appLink) {
  const box = element("div", { id: BOX_ID });
  box.dataset.parcel = parcel;

  const load = async (postcode) => {
    show({ status: "loading" });
    show(await browser.runtime.sendMessage({ type: "photo", parcel, postcode }));
  };

  const loginButton = () =>
    element("button", {
      type: "button",
      className: "inpost-photo-button",
      textContent: "Log in to InPost to see the photo here",
      onclick: () => browser.runtime.sendMessage({ type: "login" }),
    });

  const postcodeForm = (willAdd) => {
    const input = element("input", {
      type: "text",
      required: true,
      maxLength: 10,
      autocomplete: "postal-code",
      placeholder: "Delivery postcode",
      ariaLabel: "Delivery postcode",
    });
    return element(
      "form",
      {
        onsubmit: (event) => {
          event.preventDefault();
          load(input.value.trim().toUpperCase());
        },
      },
      element("p", {
        textContent: willAdd
          ? "This parcel is not in your InPost account. Enter the delivery postcode to add the parcel and see the photo."
          : "Enter the delivery postcode to see the photo.",
      }),
      input,
      element("button", { type: "submit", className: "inpost-photo-button", textContent: "Show photo" })
    );
  };

  const show = (result) => {
    appLink.classList.toggle("inpost-photo-hidden", result.status === "photo");
    switch (result.status) {
      case "loading":
        box.replaceChildren(element("p", { textContent: "Loading the delivery photo…" }));
        break;
      case "photo":
        box.replaceChildren(
          element("img", { src: result.dataUrl, alt: "Delivery photo" }),
          element("a", {
            href: result.dataUrl,
            download: `inpost-${parcel}.${result.dataUrl.startsWith("data:image/png") ? "png" : "jpg"}`,
            className: "inpost-photo-link",
            textContent: "Save the photo",
          }),
          logoutButton(show)
        );
        break;
      case "login":
        box.replaceChildren(loginButton());
        break;
      case "postcode":
        box.replaceChildren(postcodeForm(result.willAdd), logoutButton(show));
        break;
      case "none":
        box.replaceChildren(
          element("p", { textContent: "InPost has no photo for this parcel." }),
          logoutButton(show)
        );
        break;
      default:
        box.replaceChildren(
          element("p", { textContent: result.message }),
          element("button", {
            type: "button",
            className: "inpost-photo-button",
            textContent: "Try again",
            onclick: () => load(),
          }),
          logoutButton(show)
        );
    }
  };

  box.load = load;
  box.show = show;
  return box;
}

// The site changes pages without a reload, so the box follows the page content.
function update() {
  const parcel = currentParcel();
  const appLink = parcel && findAppLink();
  const box = document.getElementById(BOX_ID);
  if (box && (!appLink || box.dataset.parcel !== parcel || box.previousElementSibling !== appLink)) {
    box.remove();
  } else if (box) {
    return;
  }
  if (appLink) {
    const newBox = createBox(parcel, appLink);
    appLink.after(newBox);
    newBox.load();
  }
}

browser.runtime.onMessage.addListener((message) => {
  if (message.type !== "login-finished") {
    return;
  }
  const box = document.getElementById(BOX_ID);
  if (message.error) {
    box?.show({ status: "error", message: message.error });
  } else {
    box?.load();
  }
});

new MutationObserver(update).observe(document.documentElement, { childList: true, subtree: true });
update();
