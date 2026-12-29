/**
 * Block Editor Default Code
 * Project: Scrolling Text on LCD (lcd-scrolling-text)
 * Level: INTERMEDIATE | Category: Displays
 */

export const lcdScrollingTextBlock = {
  slug: "lcd-scrolling-text",
  title: "Scrolling Text on LCD",
  level: "INTERMEDIATE",
  category: "Displays",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Scrolling Text on 16x2 LCD\n#include <LiquidCrystal.h>\n\n// RS=7, E=8, D4=9, D5=10, D6=11, D7=12\nLiquidCrystal lcd(7, 8, 9, 10, 11, 12);\n\nvoid setup() {\n  lcd.begin(16, 2);\n  lcd.print(\"Hello, Arduino! \");\n  delay(800);\n}\n\nvoid loop() {\n  lcd.scrollDisplayLeft();\n  delay(250);\n}\n",
};

export default lcdScrollingTextBlock;
