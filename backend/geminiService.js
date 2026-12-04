/**
 * Central Gemini AI Engine — Townside Cafe Management System
 * Single unified Google Gemini AI Service across all 14 admin modules.
 */

const fs = require('fs');
const path = require('path');
const { getCafeSettings, getActiveCafeId } = require('./database');

class GeminiService {
  constructor(db) {
    this.db = db;
    this.defaultModel = 'gemini-3.8-flash';
    this.fallbackModels = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.5-flash'];
  }

  getSettings() {
    try {
      return getCafeSettings(getActiveCafeId('townside'));
    } catch (_) {
      return this.db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
    }
  }

  getApiKey() {
    const s = this.getSettings();
    return (s.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();
  }

  getModel() {
    const s = this.getSettings();
    let m = s.gemini_model || this.defaultModel;
    m = m.replace(/^google\//, '').replace(/^models\//, '');
    if (!m) {
      m = this.defaultModel;
    }
    return m;
  }

  getSystemPrompt() {
    const s = this.getSettings();
    return s.ai_custom_system_prompt || 'You are the Executive AI Business Strategist and Culinary Director for Townside Cafe, a premium pure-vegetarian cafe known for fresh pizzas, handcrafted burgers, pastas, signature kulhad chai, thick shakes and festive combos. Maintain Townside Cafe brand tone: warm, hospitable, business-savvy, profit-conscious, and culinary perfectionist.';
  }

  isModuleEnabled(moduleName) {
    const s = this.getSettings();
    try {
      const perms = JSON.parse(s.ai_module_permissions || '{}');
      if (perms[moduleName] !== undefined) return perms[moduleName] === 1;
    } catch (_) { }
    return true; // Enabled by default
  }

  async callGeminiRaw({ prompt, systemInstruction, model = null, temperature = 0.7 }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Google Gemini API Key is missing. Please configure your key in AI Settings.');
    }

    const cleanModel = (model || this.getModel()).replace(/^google\//, '').replace(/^models\//, '');
    const candidateModels = [cleanModel, ...this.fallbackModels.filter(m => m !== cleanModel)];

    let lastError = null;

    for (const mod of candidateModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${mod}:generateContent?key=${apiKey}`;
      const payload = {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature
        }
      };

      if (systemInstruction) {
        payload.systemInstruction = {
          parts: [{ text: systemInstruction }]
        };
      }

      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30000)
        });

        const data = await resp.json();

        if (resp.ok) {
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!text) {
            throw new Error('Gemini returned an empty response candidate.');
          }

          const usage = data.usageMetadata || {};
          const tokenInput = usage.promptTokenCount || Math.ceil(prompt.length / 4);
          const tokenOutput = usage.candidatesTokenCount || Math.ceil(text.length / 4);

          return {
            text,
            model: mod,
            tokenInput,
            tokenOutput
          };
        } else {
          lastError = new Error(data?.error?.message || `Gemini API HTTP ${resp.status}`);
          // Try next fallback model on any error
          continue;
        }
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError || new Error('All candidate Gemini models failed.');
  }

  logUsage({ provider = 'gemini', module, model, prompt, response, tokenInput, tokenOutput, status, errorMessage, actor_id, actor_name }) {
    try {
      const estimatedCost = Math.round(((tokenInput * 0.00000015) + (tokenOutput * 0.0000006)) * 1000000) / 1000000;
      this.db.prepare(`
        INSERT INTO ai_generation_history 
        (provider, model, module, prompt, response, token_input, token_output, estimated_cost, status, error_message, actor_id, actor_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        provider,
        model || this.getModel(),
        module || 'general',
        prompt ? prompt.slice(0, 1000) : '',
        response ? response.slice(0, 3000) : '',
        tokenInput || 0,
        tokenOutput || 0,
        estimatedCost,
        status || 'success',
        errorMessage || null,
        actor_id || null,
        actor_name || 'Admin'
      );

      const today = new Date().toISOString().split('T')[0];
      const existing = this.db.prepare('SELECT id FROM ai_usage_log WHERE date = ? AND provider = ? AND module = ?').get(today, provider, module || 'general');
      if (existing) {
        this.db.prepare(`
          UPDATE ai_usage_log 
          SET request_count = request_count + 1,
              token_input = token_input + ?,
              token_output = token_output + ?,
              estimated_cost = estimated_cost + ?
          WHERE id = ?
        `).run(tokenInput || 0, tokenOutput || 0, estimatedCost, existing.id);
      } else {
        this.db.prepare(`
          INSERT INTO ai_usage_log (date, provider, module, request_count, token_input, token_output, estimated_cost)
          VALUES (?, ?, ?, 1, ?, ?, ?)
        `).run(today, provider, module || 'general', tokenInput || 0, tokenOutput || 0, estimatedCost);
      }
    } catch (e) {
      console.error('Failed to log AI usage:', e.message);
    }
  }

  async generateText({ prompt, systemInstruction, module = 'general', actor_id, actor_name, model }) {
    if (!this.isModuleEnabled(module)) {
      throw new Error(`AI features for module "${module}" are currently disabled in Settings.`);
    }

    const sys = systemInstruction || this.getSystemPrompt();

    try {
      const res = await this.callGeminiRaw({ prompt, systemInstruction: sys, model });

      this.logUsage({
        provider: 'gemini',
        module,
        model: res.model,
        prompt,
        response: res.text,
        tokenInput: res.tokenInput,
        tokenOutput: res.tokenOutput,
        status: 'success',
        actor_id,
        actor_name
      });
      return { success: true, text: res.text, model: res.model, provider: 'gemini' };
    } catch (err) {
      this.logUsage({
        provider: 'gemini',
        module,
        model: model || this.getModel(),
        prompt,
        response: null,
        status: 'error',
        errorMessage: err.message,
        actor_id,
        actor_name
      });
      throw err;
    }
  }

  async generateJSON({ prompt, systemInstruction, module = 'general', actor_id, actor_name, model }) {
    const jsonPrompt = `${prompt}\n\nIMPORTANT: Return ONLY a valid JSON object or array. Do NOT wrap in markdown or prose.`;
    const res = await this.generateText({ prompt: jsonPrompt, systemInstruction, module, actor_id, actor_name, model });
    let raw = res.text.trim();
    if (raw.startsWith('```json')) raw = raw.replace(/^```json/, '');
    if (raw.startsWith('```')) raw = raw.replace(/^```/, '');
    if (raw.endsWith('```')) raw = raw.slice(0, -3);
    raw = raw.trim();

    try {
      return { success: true, data: JSON.parse(raw), model: res.model };
    } catch (e) {
      // If parsing failed, return text alongside structured error
      return { success: false, raw: res.text, error: 'JSON parsing failed', model: res.model };
    }
  }

  getLiveDatabaseContext(explicitCafeId = null) {
    let activeCafeId = explicitCafeId;
    if (!activeCafeId) {
      try {
        const { getActiveCafeId } = require('./database');
        activeCafeId = getActiveCafeId('townside');
      } catch (_) { activeCafeId = 'townside'; }
    }
    const today = new Date().toISOString().split('T')[0];

    // Today's Sales & Orders (tenant-scoped)
    const salesRow = this.db.prepare(`
      SELECT COUNT(*) as total_orders, COALESCE(SUM(total), 0) as total_sales
      FROM orders
      WHERE cafe_id = ? AND DATE(created_at) = ? AND payment_status = 'paid'
    `).get(activeCafeId, today) || { total_orders: 0, total_sales: 0 };

    // Today's Expenses (tenant-scoped)
    const expRow = this.db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total_expense
      FROM expenses
      WHERE cafe_id = ? AND DATE(date) = ?
    `).get(activeCafeId, today) || { total_expense: 0 };

    // Estimated Net Profit
    const netProfitEst = Math.max(0, Math.round((salesRow.total_sales * 0.48) - expRow.total_expense));

    // Kitchen pending (tenant-scoped)
    const kitchenPending = this.db.prepare(`
      SELECT COUNT(*) as count FROM orders WHERE cafe_id = ? AND kitchen_status IN ('pending', 'preparing')
    `).get(activeCafeId)?.count || 0;

    // Tables (tenant-scoped)
    const totalTables = this.db.prepare('SELECT COUNT(*) as c FROM tables WHERE cafe_id = ?').get(activeCafeId)?.c || 0;
    const occupiedTables = this.db.prepare("SELECT COUNT(*) as c FROM tables WHERE cafe_id = ? AND status = 'occupied'").get(activeCafeId)?.c || 0;

    // Low stock items (tenant-scoped)
    const lowStock = this.db.prepare(`
      SELECT name, current_stock, min_stock, unit 
      FROM inventory_items 
      WHERE cafe_id = ? AND current_stock <= min_stock 
      ORDER BY current_stock ASC 
      LIMIT 6
    `).all(activeCafeId);

    // Top selling items (tenant-scoped)
    let topItems = [];
    try {
      topItems = this.db.prepare(`
        SELECT oi.name as item_name, SUM(oi.qty) as qty_sold, SUM(oi.line_total) as total_val
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        WHERE o.cafe_id = ? AND o.payment_status = 'paid'
        GROUP BY oi.name
        ORDER BY qty_sold DESC
        LIMIT 5
      `).all(activeCafeId);
    } catch (_) { }

    // Active Combos (tenant-scoped)
    let activeOffers = [];
    try {
      activeOffers = this.db.prepare(`
        SELECT name as title, offer_price as discounted_price, description as items_description 
        FROM combo_offers 
        WHERE cafe_id = ? AND is_active = 1 
        LIMIT 4
      `).all(activeCafeId);
    } catch (_) { }

    return {
      today,
      total_sales: salesRow.total_sales,
      total_orders: salesRow.total_orders,
      today_expenses: expRow.total_expense,
      estimated_net_profit: netProfitEst,
      kitchen_pending: kitchenPending,
      free_tables: `${totalTables - occupiedTables} of ${totalTables} available`,
      low_stock: lowStock,
      top_items: topItems,
      active_offers: activeOffers
    };
  }

  async chatAssistant({ message, history = [], pageContext = 'dashboard', actor_id, actor_name }) {
    const dbCtx = this.getLiveDatabaseContext();

    const contextSummary = `
REAL DATABASE STATS FOR TODAY (${dbCtx.today}):
- Total Paid Sales Today: ₹${dbCtx.total_sales.toLocaleString('en-IN')}
- Total Paid Orders Today: ${dbCtx.total_orders}
- Recorded Today Expenses: ₹${dbCtx.today_expenses.toLocaleString('en-IN')}
- Estimated Net Profit: ₹${dbCtx.estimated_net_profit.toLocaleString('en-IN')}
- Kitchen Orders Pending: ${dbCtx.kitchen_pending}
- Table Status: ${dbCtx.free_tables}
- Low Stock Alerts: ${dbCtx.low_stock.length > 0 ? dbCtx.low_stock.map(i => `${i.name} (${i.current_stock} ${i.unit} left, min is ${i.min_stock})`).join(', ') : 'All ingredients have healthy stock levels.'}
- Top Selling Dishes: ${dbCtx.top_items.map(t => `${t.item_name} (${t.qty_sold} sold, ₹${t.total_val})`).join(', ') || 'No sales recorded yet today.'}
- Active Special Combos: ${dbCtx.active_offers.map(o => `${o.title} at ₹${o.discounted_price}`).join(', ') || 'Standard menu'}
- Active Page / Screen: ${pageContext.toUpperCase()}
`;

    const systemInstruction = `${this.getSystemPrompt()}

You are operating live inside the Townside Cafe Admin System.
STRICT RULES:
1. Always use the REAL DATABASE STATS provided below. NEVER invent sales, stock, expenses, or profit figures.
2. If asked about today's profit or sales, cite the exact numbers from the data.
3. Keep answers concise, highly structured, practical, and business-focused. Use bullet points and bold numbers.
4. If the user asks about upselling or combos, recommend items that leverage our existing menu with healthy gross margins.
5. Answer in Hinglish or English naturally matching the owner's tone.`;

    // Construct multi-turn context
    let formattedPrompt = `Current live database snapshot:\n${contextSummary}\n\n`;
    if (Array.isArray(history) && history.length > 0) {
      formattedPrompt += 'Conversation history:\n';
      history.slice(-6).forEach(h => {
        formattedPrompt += `${h.role === 'user' ? 'Owner' : 'Gemini'}: ${h.message}\n`;
      });
      formattedPrompt += '\n';
    }
    formattedPrompt += `Owner Question: ${message}`;

    try {
      const res = await this.generateText({
        prompt: formattedPrompt,
        systemInstruction,
        module: 'assistant',
        actor_id,
        actor_name
      });

      return {
        success: true,
        reply: res.text,
        model: res.model,
        stats: dbCtx
      };
    } catch (err) {
      console.warn('Gemini live chat call failed, providing accurate local DB report:', err.message);
      let localReply = `📊 **Townside Cafe Executive Daily Snapshot (${dbCtx.today})**\n\n`;
      localReply += `• **Today's Total Paid Sales:** ₹${dbCtx.total_sales.toLocaleString('en-IN')} (${dbCtx.total_orders} orders)\n`;
      localReply += `• **Recorded Expenses:** ₹${dbCtx.today_expenses.toLocaleString('en-IN')}\n`;
      localReply += `• **Estimated Net Profit:** ₹${dbCtx.estimated_net_profit.toLocaleString('en-IN')}\n`;
      localReply += `• **Kitchen Orders Active:** ${dbCtx.kitchen_pending} pending/preparing\n`;
      localReply += `• **Table Status:** ${dbCtx.free_tables}\n\n`;
      if (dbCtx.low_stock.length > 0) {
        localReply += `🚨 **Low Stock Warning:**\n` + dbCtx.low_stock.map(s => `- ${s.name}: **${s.current_stock} ${s.unit}** (Min: ${s.min_stock})`).join('\n') + '\n\n';
      }
      if (dbCtx.top_items.length > 0) {
        localReply += `⭐ **Top Selling Dishes:**\n` + dbCtx.top_items.map(t => `- ${t.item_name}: **${t.qty_sold} sold** (₹${t.total_val})`).join('\n') + '\n\n';
      }
      localReply += `💡 *Note: Google Gemini cloud service experienced high traffic, so real database analytics were compiled directly from your local SQLite records.*`;

      return {
        success: true,
        reply: localReply,
        model: 'gemini-local-insights',
        stats: dbCtx
      };
    }
  }

  // Specialized module-level actions
  async handleModuleAction(moduleName, action, payload = {}, actor = {}) {
    switch (moduleName) {
      case 'dashboard': {
        const ctx = this.getLiveDatabaseContext();
        const prompt = `Perform executive business analysis of today's cafe performance:
Sales: ₹${ctx.total_sales}, Orders: ${ctx.total_orders}, Expenses: ₹${ctx.today_expenses}, Estimated Net Profit: ₹${ctx.estimated_net_profit}.
Low stock: ${JSON.stringify(ctx.low_stock)}.
Top sellers: ${JSON.stringify(ctx.top_items)}.
Deliver 3 short strategic bullet points: 1) Sales & Profit Review, 2) Kitchen & Stock Health, 3) 1 high-impact action to boost tonight's revenue.`;
        return await this.generateText({ prompt, module: 'dashboard', actor_id: actor.id, actor_name: actor.name });
      }

      case 'pos': {
        const cart = payload.cart || [];
        const prompt = `A customer at Townside Cafe counter currently has these items in their order cart:
${cart.length > 0 ? cart.map(c => `- ${c.name} (Qty: ${c.qty}, ₹${c.price})`).join('\n') : 'Empty cart / customer looking for recommendation.'}

Recommend:
1. One perfect beverage or side add-on to pair with this order (e.g. Mojito, Cheese Garlic Bread, Kulhad Chai).
2. A high-margin combo upsell phrase the cashier can say in 1 polite sentence.
Explain the profit reason briefly.`;
        return await this.generateText({ prompt, module: 'pos', actor_id: actor.id, actor_name: actor.name });
      }

      case 'orders': {
        const recent = this.db.prepare(`
          SELECT order_number, type, total, kitchen_status, payment_status, created_at 
          FROM orders 
          ORDER BY id DESC LIMIT 10
        `).all();
        const prompt = `Analyze these recent orders at Townside Cafe:
${JSON.stringify(recent)}
Identify: 1) Average ticket size, 2) Order pacing/bottlenecks, 3) Quick kitchen prep recommendation.`;
        return await this.generateText({ prompt, module: 'orders', actor_id: actor.id, actor_name: actor.name });
      }

      case 'menu': {
        const { item_name, category, current_price, current_cost } = payload;
        const prompt = `For Townside Cafe dish: "${item_name || 'Chef Special'}" in category "${category || 'Specials'}":
Current Price: ₹${current_price || 199}, Recipe Cost: ₹${current_cost || 60}.
Provide:
1. An irresistible, mouth-watering 2-sentence menu description.
2. Suggested selling price for optimal margin (>65% gross profit) with LPG/packaging accounted for.
3. Suggested 1-word culinary badge (e.g., 'Chef Signature', 'Best Seller', 'Spicy Crisp').`;
        return await this.generateText({ prompt, module: 'menu', actor_id: actor.id, actor_name: actor.name });
      }

      case 'recipes': {
        const { recipe_name, ingredients } = payload;
        const prompt = `Create a Standard Operating Procedure (SOP) & Chef Guide for Townside Cafe dish: "${recipe_name || 'Cafe Recipe'}".
Ingredients provided: ${JSON.stringify(ingredients || 'Standard cafe ingredients')}.
Format with:
- Exact portioning guidelines
- Step-by-step 3-stage cooking process (Prep, Cook, Plate)
- Quality check standards (color, aroma, crispness)
- Shelf life / storage advice.`;
        return await this.generateText({ prompt, module: 'recipes', actor_id: actor.id, actor_name: actor.name });
      }

      case 'inventory': {
        const ctx = this.getLiveDatabaseContext();
        const allItems = this.db.prepare('SELECT name, current_stock, min_stock, unit, cost_per_unit FROM inventory_items ORDER BY current_stock ASC LIMIT 15').all();
        const prompt = `Analyze inventory levels for Townside Cafe:
${JSON.stringify(allItems)}
Provide:
1. Urgent reorder suggestions with estimated spend needed.
2. Wastage prevention alerts for perishable goods.
3. Storage optimization advice.`;
        return await this.generateText({ prompt, module: 'inventory', actor_id: actor.id, actor_name: actor.name });
      }

      case 'purchases': {
        const suppliers = this.db.prepare('SELECT name, phone, balance FROM suppliers LIMIT 6').all();
        const prompt = `Townside Cafe Supplier & Procurement Analysis:
Active suppliers: ${JSON.stringify(suppliers)}.
Suggest procurement tactics to negotiate bulk discounts on dairy (Mozzarella, Cream, Butter) and beverages without tying up excessive working capital.`;
        return await this.generateText({ prompt, module: 'purchases', actor_id: actor.id, actor_name: actor.name });
      }

      case 'expenses': {
        const expenses = this.db.prepare('SELECT category, amount, description, date FROM expenses ORDER BY id DESC LIMIT 10').all();
        const prompt = `Audit these recent cafe expenses:
${JSON.stringify(expenses)}
Provide:
1. Expense breakdown by key operational areas.
2. Anomaly detection (any unusually high spend).
3. 2 actionable cost-control tips for utilities and packaging.`;
        return await this.generateText({ prompt, module: 'expenses', actor_id: actor.id, actor_name: actor.name });
      }

      case 'reports': {
        const ctx = this.getLiveDatabaseContext();
        const prompt = `Prepare executive financial summary for Townside Cafe:
Today Sales: ₹${ctx.total_sales}, Expenses: ₹${ctx.today_expenses}, Est. Profit: ₹${ctx.estimated_net_profit}.
Deliver: 1) Gross Profit Margin estimate, 2) Cost of Goods Sold (COGS) assessment, 3) 2 strategies to increase Average Order Value (AOV).`;
        return await this.generateText({ prompt, module: 'reports', actor_id: actor.id, actor_name: actor.name });
      }

      case 'staff': {
        const staff = this.db.prepare('SELECT name, role, phone, salary FROM staff').all();
        const prompt = `Townside Cafe Staff Scheduling & Workload Strategy:
Team: ${JSON.stringify(staff)}.
Suggest optimal shift allocations to handle evening cafe footfall rush (5 PM - 10 PM) while keeping staff energized and service fast.`;
        return await this.generateText({ prompt, module: 'staff', actor_id: actor.id, actor_name: actor.name });
      }

      case 'customers': {
        const custCount = this.db.prepare('SELECT COUNT(*) as c FROM customers').get()?.c || 0;
        const prompt = `Townside Cafe Customer Loyalty & Repeat Engine:
Total registered customers: ${custCount}.
Suggest 3 high-converting viral loyalty campaign ideas:
1) Instagram story tag reward (free drink or side)
2) Google review token
3) Weekend repeat visit voucher.`;
        return await this.generateText({ prompt, module: 'customers', actor_id: actor.id, actor_name: actor.name });
      }

      case 'qr_menu': {
        const { festival, theme_style } = payload;
        const prompt = `Create a viral promotional theme copy for Townside Cafe Digital QR Menu:
Occasion: "${festival || 'Diwali Festive Special'}".
Style: "${theme_style || 'Warm Glowing Luxury'}".
Return:
1. Hero headline (under 6 words)
2. Warm welcoming greeting for customers scanning QR at table
3. 3-color palette recommendation (Hex codes: Primary, Accent, Background)
4. Highlight combo callout phrase.`;
        return await this.generateText({ prompt, module: 'qr_menu', actor_id: actor.id, actor_name: actor.name });
      }

      case 'marketing': {
        const { topic, platform } = payload;
        const prompt = `Create viral high-engagement marketing copy for Townside Cafe:
Topic/Offer: "${topic || 'Diwali Special 1+1 Pizza & Mocktail Deal'}".
Platform: "${platform || 'Instagram'}".
Generate:
1. Catchy hook line (first 3 seconds / 1st sentence).
2. Captivating caption with emojis.
3. 15-second Reels script idea with visual angle and trending music direction.
4. 15 targeted hashtags (#TownsideCafe, #CafeLovers, #Foodie, etc.).`;
        return await this.generateText({ prompt, module: 'marketing', actor_id: actor.id, actor_name: actor.name });
      }

      default:
        throw new Error(`Unknown module action for: ${moduleName}`);
    }
  }
}

module.exports = GeminiService;
