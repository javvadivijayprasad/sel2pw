import { describe, expect, it } from "vitest";
import { transformMethodBody } from "../../src/transformers/bodyTransformer";

const body = (src: string) => transformMethodBody(src, "Test.java").body;

// Before 2.2.0 the chained-call rules could start matching halfway through a chain,
// which put `await` in the middle of an expression:
//   getAndroidDriver().findElement(btn).click();  ->  getAndroidDriver()await .findElement(btn).click();
describe("await on chained calls", () => {
  it("puts await at the start of a chain ending in .click()", () => {
    expect(body("getAndroidDriver().findElement(addContactButton).click();")).toBe(
      "await getAndroidDriver().findElement(addContactButton).click();",
    );
  });

  it("puts await at the start of a chain ending in .getText()", () => {
    expect(body("driver.switchTo().alert().getText();")).toBe(
      "await driver.switchTo().alert().innerText();",
    );
  });

  it("puts await at the start of a chain ending in .sendKeys()", () => {
    expect(body("mobileContactsPage.getContactFormFields().get(0).sendKeys(x);")).toBe(
      "await mobileContactsPage.getContactFormFields().get(0).fill(x);",
    );
  });

  it("never produces `)await .`", () => {
    const out = body(
      [
        "getAndroidDriver().findElementByName(saveButton).click();",
        'LogUtils.info("Alert: " + driver.switchTo().alert().getText());',
        "page.getRows().get(2).sendKeys(value);",
      ].join("\n"),
    );
    expect(out).not.toMatch(/\)await\s*\./);
  });

  it("does not double-await or change simple calls", () => {
    expect(body("loginButton.click();")).toBe("await loginButton.click();");
    expect(body("await foo.bar().click();")).toBe("await foo.bar().click();");
  });

  it("drops wait.until(visibilityOf / elementToBeClickable) when a call follows", () => {
    expect(
      body("return wait.until(ExpectedConditions.visibilityOf(productName)).getText();"),
    ).toBe("return await productName.innerText();");
    expect(
      body("wait.until(ExpectedConditions.elementToBeClickable(checkoutBtn)).click();"),
    ).toBe("await checkoutBtn.click();");
  });

  it("handles two chains in one expression", () => {
    expect(body("x = list.get(0).getText() + y.getText();")).toBe(
      "x = await list[0].innerText() + await y.innerText();",
    );
  });
});
