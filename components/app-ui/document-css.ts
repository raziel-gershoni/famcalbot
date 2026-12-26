/** What the documents drawn in the app's look say in their <head> (the Mini App's and the zmanim link's root layouts): an app, not a page to zoom. */
export const DOCUMENT_CSS = `
          /* Prevent iOS auto-zoom on input focus (requires 16px minimum) */
          input, select, textarea {
            font-size: 16px !important;
          }
          /* Disable touch manipulation zoom */
          html {
            touch-action: manipulation;
          }
        `;
