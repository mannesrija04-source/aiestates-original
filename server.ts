/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { SAMPLE_PROPERTIES } from './src/data/properties';
import { LifestyleProfile, Property } from './src/types';

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Helper to check and initialize GoogleGenAI lazily
let aiInstance: GoogleGenAI | null = null;
const isGeminiEnabled = !!process.env.GEMINI_API_KEY;

function getGeminiClient(): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) {
    return null;
  }
  if (!aiInstance) {
    aiInstance = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiInstance;
}

// 1. API: Get Status/Info
app.get('/api/status', (req, res) => {
  res.json({
    status: 'ok',
    geminiEnabled: isGeminiEnabled,
  });
});

// 2. API: Get all sample properties
app.get('/api/properties', (req, res) => {
  res.json(SAMPLE_PROPERTIES);
});

// Helper: fallback simulated analysis when Gemini key is missing
function generateSimulatedAnalysis(property: Property, profile: LifestyleProfile) {
  let score = property.defaultAiScore;
  const reasoning: string[] = [];

  // Match budget
  if (profile.budget > 0) {
    if (property.price <= profile.budget) {
      score += 3;
      reasoning.push(`Fits perfectly within your maximum budget of ₹${profile.budget} Lakhs (priced at ₹${property.price} Lakhs).`);
    } else {
      const excess = property.price - profile.budget;
      const penalty = Math.min(15, Math.ceil(excess / 5));
      score -= penalty;
      reasoning.push(`Exceeds your preferred budget by ₹${excess} Lakhs, which might stretch your finances.`);
    }
  }

  // Work from Home match
  if (profile.workFromHome) {
    if (property.bedrooms >= 3) {
      score += 4;
      reasoning.push(`Excellent fit for WFH: with ${property.bedrooms} bedrooms, you can easily designate a dedicated quiet home office.`);
    } else {
      score -= 2;
      reasoning.push(`Having ${property.bedrooms} bedrooms might feel slightly cramped if you require a separate dedicated office space while family is home.`);
    }
  }

  // Has children match
  if (profile.hasChildren) {
    const nearbySchoolsCount = property.schoolsNearby.length;
    const closestSchool = property.schoolsNearby.reduce((prev, curr) => (prev.distanceKm < curr.distanceKm ? prev : curr), property.schoolsNearby[0]);
    if (closestSchool && closestSchool.distanceKm <= 2) {
      score += 5;
      reasoning.push(`Highly child-friendly: ${closestSchool.name} is exceptionally close, located just ${closestSchool.distanceKm} km away.`);
    } else {
      reasoning.push(`Nearby schools are moderately distant (nearest is ${closestSchool?.distanceKm || 'N/A'} km). School commute might take longer.`);
    }
  }

  // Prefer Metro match
  if (profile.preferMetro) {
    const closestMetro = property.metroNearby.reduce((prev, curr) => (prev.distanceKm < curr.distanceKm ? prev : curr), property.metroNearby[0]);
    if (closestMetro && closestMetro.distanceKm <= 1.5) {
      score += 6;
      reasoning.push(`Outstanding transit-oriented location: ${closestMetro.name} is within walking distance (${closestMetro.distanceKm} km).`);
    } else if (closestMetro) {
      score -= 2;
      reasoning.push(`Metro connectivity is fair, with ${closestMetro.name} located ${closestMetro.distanceKm} km away.`);
    } else {
      score -= 5;
      reasoning.push(`No metro stations are immediately nearby, which might increase daily highway commute times.`);
    }
  }

  // Investment purpose
  if (profile.purpose === 'investment') {
    if (property.defaultAppreciationPotential === 'High') {
      score += 5;
      reasoning.push(`Top-tier investment choice: located in a high-appreciation micro-market (${property.location}) with strong growth indicators.`);
    } else {
      score += 1;
      reasoning.push(`Stable investment potential with moderate year-on-year market appreciation projected for ${property.location}.`);
    }
  } else {
    reasoning.push(`Excellent community environment built by a highly rated developer (${property.builder}) making it ideal for self-living.`);
  }

  // Bound score
  score = Math.max(40, Math.min(99, score));

  return {
    propertyId: property.id,
    score,
    fairness: property.defaultFairness,
    safetyScore: property.defaultSafetyScore,
    appreciationPotential: property.defaultAppreciationPotential,
    reasoning: reasoning.slice(0, 4),
    nearbyAnalysis: {
      schools: property.schoolsNearby.map(s => `${s.name} (${s.distanceKm} km)`).join(', ') || 'None immediately recorded nearby.',
      hospitals: property.hospitalsNearby.map(h => `${h.name} (${h.distanceKm} km)`).join(', ') || 'Medical facilities are located a short drive away.',
      metro: property.metroNearby.map(m => `${m.name} (${m.distanceKm} km)`).join(', ') || 'No public rapid transit lines directly active.',
      general: `A well-designed neighborhood in ${property.location}, ${property.city} matching essential lifestyle elements.`
    }
  };
}

// 3. API: Analyze property matching a lifestyle profile
app.post('/api/analyze-property', async (req, res) => {
  const { property, profile }: { property: Property; profile: LifestyleProfile } = req.body;

  if (!property || !profile) {
    res.status(400).json({ error: 'Missing property or profile payload' });
    return;
  }

  const ai = getGeminiClient();

  if (!ai) {
    // Return high-fidelity local fallback calculations
    const simulated = generateSimulatedAnalysis(property, profile);
    res.json({ ...simulated, simulated: true });
    return;
  }

  try {
    const prompt = `
      You are an expert real estate consultant and investment analyst.
      Analyze this property for a buyer with the following lifestyle profile:
      
      PROPERTY DETAILS:
      - Name: ${property.name}
      - Price: ₹${property.price} Lakhs (Original Builder Asking Price: ₹${property.originalPrice} Lakhs)
      - Location: ${property.location}, ${property.city}
      - Type: ${property.type}
      - Bedrooms: ${property.bedrooms}, Bathrooms: ${property.bathrooms}, Area: ${property.area} sqft
      - Builder: ${property.builder}
      - Amenities: ${property.amenities.join(', ')}
      - Description: ${property.description}
      - Nearby Schools: ${JSON.stringify(property.schoolsNearby)}
      - Nearby Hospitals: ${JSON.stringify(property.hospitalsNearby)}
      - Nearby Metro: ${JSON.stringify(property.metroNearby)}
      - Recent Price Trend (last 5 years, price/sqft): ${JSON.stringify(property.defaultPriceTrend)}

      BUYER PROFILE:
      - Max Budget limit: ₹${profile.budget} Lakhs
      - Works from Home: ${profile.workFromHome ? 'Yes (needs office space / quiet)' : 'No'}
      - Has Children: ${profile.hasChildren ? 'Yes (needs good schools nearby / secure play areas)' : 'No'}
      - Owns a Car: ${profile.ownCar ? 'Yes (needs dedicated parking)' : 'No'}
      - Prefers Metro Public Transport: ${profile.preferMetro ? 'Yes (needs metro within 1.5km)' : 'No'}
      - Core Buying Purpose: ${profile.purpose === 'investment' ? 'Investment / Capital Appreciation' : 'Residential Living / End-use'}
      - Workplace Location: ${profile.workplaceLocation || 'Not specified'}

      INSTRUCTIONS:
      Evaluate and output a structured JSON analysis exactly matching the required schema.
      Calculate:
      1. An overall match score out of 100 based on the lifestyle constraints.
      2. Price Fairness: "Fair Price", "Overpriced", or "Great Deal" (Compare current price, original price, and location trends).
      3. Safety Score: A rating from 0-100 for security, gated amenities, and block safety.
      4. Appreciation Potential: "High", "Medium", or "Low" based on area trajectory.
      5. Provide exactly 3-4 professional, bullet-point reasons justifying the score and suitability under the buyer's profile constraints.
      6. Provide short neighborhood comments for schools, hospitals, metro, and general feel.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.INTEGER, description: 'Match score out of 100.' },
            fairness: { type: Type.STRING, description: "Must be: 'Fair Price', 'Overpriced', or 'Great Deal'" },
            safetyScore: { type: Type.INTEGER, description: 'Rating from 50 to 100.' },
            appreciationPotential: { type: Type.STRING, description: "Must be: 'High', 'Medium', or 'Low'" },
            reasoning: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Exactly 3 to 4 specific suitability bullet-point reason sentences.'
            },
            nearbyAnalysis: {
              type: Type.OBJECT,
              properties: {
                schools: { type: Type.STRING, description: 'Summary of schools and distance relevance.' },
                hospitals: { type: Type.STRING, description: 'Summary of hospitals and emergency access.' },
                metro: { type: Type.STRING, description: 'Metro connectivity details.' },
                general: { type: Type.STRING, description: 'General district livability comment.' }
              },
              required: ['schools', 'hospitals', 'metro', 'general']
            }
          },
          required: ['score', 'fairness', 'safetyScore', 'appreciationPotential', 'reasoning', 'nearbyAnalysis']
        }
      }
    });

    const data = JSON.parse(response.text?.trim() || '{}');
    res.json({ ...data, propertyId: property.id, simulated: false });
  } catch (error: any) {
    console.error('Gemini analyze-property error:', error);
    // Fallback on failure
    const simulated = generateSimulatedAnalysis(property, profile);
    res.json({ ...simulated, simulated: true, error: error.message });
  }
});

// 4. API: Property Comparison Analysis
app.post('/api/compare', async (req, res) => {
  const { properties, profile }: { properties: Property[]; profile: LifestyleProfile } = req.body;

  if (!properties || !properties.length || !profile) {
    res.status(400).json({ error: 'Missing properties list or lifestyle profile' });
    return;
  }

  const ai = getGeminiClient();

  if (!ai) {
    // Generate simulated comparison markdown
    let simulatedMarkdown = `### AI Property Comparison Matrix (Simulated)
      
We analyzed the following **${properties.length} properties** against your specific lifestyle constraints:

`;
    properties.forEach((prop) => {
      const sim = generateSimulatedAnalysis(prop, profile);
      simulatedMarkdown += `#### 🏠 ${prop.name} (${prop.location}) — Match Score: **${sim.score}/100**
* **Price & Value:** ₹${prop.price} Lakhs (${sim.fairness})
* **Investment Potential:** **${sim.appreciationPotential}** appreciation potential.
* **Key Suitability Point:** ${sim.reasoning[0] || 'Good overall match.'}
* **Pros:** Excellent build quality by ${prop.builder}; close proximity to key facilities.
* **Cons:** ${prop.bedrooms < 3 ? 'Only has 2 bedrooms; might feel slightly cozy.' : 'Higher maintenance costs for luxury enclaves.'}

`;
    });

    simulatedMarkdown += `\n**💡 Advisor Recommendation:** Based on your target budget of ₹${profile.budget || 'N/A'} Lakhs, the property **${
      properties.reduce((prev, curr) => (generateSimulatedAnalysis(prev, profile).score > generateSimulatedAnalysis(curr, profile).score ? prev : curr)).name
    }** is your absolute top-ranking match, delivering the best value and neighborhood infrastructure.`;

    res.json({ analysis: simulatedMarkdown, simulated: true });
    return;
  }

  try {
    const prompt = `
      You are an elite real estate investment advisor. Provide an in-depth comparative analysis for up to 4 selected properties under the lens of the buyer's lifestyle profile.
      
      PROPERTIES TO COMPARE:
      ${properties.map(p => `
        - Name: ${p.name} in ${p.location}
        - Price: ₹${p.price} Lakhs (asking), Area: ${p.area} sqft, Type: ${p.type}
        - Bedrooms: ${p.bedrooms}, Bathrooms: ${p.bathrooms}
        - Builder: ${p.builder}
        - Key Facilities Distance: Schools: ${JSON.stringify(p.schoolsNearby)}, Hospitals: ${JSON.stringify(p.hospitalsNearby)}, Metro: ${JSON.stringify(p.metroNearby)}
        - Amenities: ${p.amenities.join(', ')}
      `).join('\n')}

      BUYER LIFESTYLE CONSTRAINTS:
      - Max Budget: ₹${profile.budget} Lakhs
      - Works from Home: ${profile.workFromHome ? 'Yes' : 'No'}
      - Has Kids: ${profile.hasChildren ? 'Yes' : 'No'}
      - Owns Car: ${profile.ownCar ? 'Yes' : 'No'}
      - Transit Preference: ${profile.preferMetro ? 'Wants near Metro' : 'Not critical'}
      - Purpose: ${profile.purpose === 'investment' ? 'Wealth creation' : 'Residential living'}
      - Workplace: ${profile.workplaceLocation || 'Not specified'}

      INSTRUCTIONS:
      Produce a gorgeous, professional Markdown-formatted comparative report. Include:
      1. A summary comparative verdict indicating the clear winner for their profile and why.
      2. A structured breakdown highlighting:
         - Budget suitability and Value-for-Money
         - Transit & Commute efficiency
         - Lifestyle Compatibility (WFH, school proximity, car parking, amenities)
         - Gated security and Builder Reputational Rating
      3. A clear Bullet-Point Pros & Cons summary for each property in the list.
      Keep it objective, realistic, and highly helpful.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: prompt,
    });

    res.json({ analysis: response.text, simulated: false });
  } catch (error: any) {
    console.error('Gemini compare error:', error);
    res.status(500).json({ error: 'Failed to run AI comparison', details: error.message });
  }
});

// 5. API: Property Chatbot Q&A
app.post('/api/chat', async (req, res) => {
  const { messages, profile }: { messages: { sender: 'user' | 'bot'; text: string }[]; profile: LifestyleProfile } = req.body;

  if (!messages || !messages.length) {
    res.status(400).json({ error: 'Messages array is empty' });
    return;
  }

  const ai = getGeminiClient();
  const latestUserMessage = messages[messages.length - 1].text;

  // Compile a context string of all available properties for the assistant
  const propertyContext = SAMPLE_PROPERTIES.map(p => `
    ID: ${p.id}
    Name: ${p.name}
    Price: ₹${p.price} Lakhs
    Location: ${p.location}, ${p.city}
    Type: ${p.type}
    Bedrooms: ${p.bedrooms}, Bathrooms: ${p.bathrooms}, Area: ${p.area} sqft
    Builder: ${p.builder}
    Amenities: ${p.amenities.join(', ')}
    Schools Nearby: ${JSON.stringify(p.schoolsNearby)}
    Hospitals Nearby: ${JSON.stringify(p.hospitalsNearby)}
    Metro Nearby: ${JSON.stringify(p.metroNearby)}
    Default AI Score: ${p.defaultAiScore}/100, Price Fairness: ${p.defaultFairness}, Safety: ${p.defaultSafetyScore}/100
  `).join('\n\n');

  if (!ai) {
    // Local intelligent simulated response helper
    let reply = `I'd be glad to help! (Demoware simulated response - to enable live conversation, configure GEMINI_API_KEY in Secrets).

`;
    const lower = latestUserMessage.toLowerCase();
    if (lower.includes('bhk') || lower.includes('bedroom') || lower.includes('lakh') || lower.includes('under') || lower.includes('budget')) {
      reply += `Based on our current listings in Hyderabad, here are some great matches matching your query:
      
1. **My Home Bhooja (Hitec City):** Premium 3 BHK ultra-luxury apartment. Priced at ₹260 Lakhs. Metro is just 0.5km away!
2. **Aurobindo Regent (Kondapur):** Excellent 2 BHK at ₹85 Lakhs. Located perfectly for IT professionals.
3. **Aparna CyberZon (Nallagandla):** Exceptional value 2 BHK priced at ₹78 Lakhs, with fantastic family parks.
4. **Vasavi Crown (Miyapur):** Super affordable 2 BHK close to Miyapur Metro, priced at just ₹48 Lakhs!

Which of these would you like to compare or see detailed ratings for?`;
    } else if (lower.includes('compare') || lower.includes('difference')) {
      reply += `Comparing options is my specialty! If you head over to the **"Property Comparison"** tab, you can select up to 4 properties and view an side-by-side comparison matrix.
      
As a quick comparison:
- **Aurobindo Regent (Kondapur, ₹85 Lakhs)** is standard premium apartment, perfect for mid-level software workers.
- **My Home Bhooja (Hitec City, ₹260 Lakhs)** is an ultra-premium lifestyle estate with concierge facilities.
- **Vasavi Crown (Miyapur, ₹48 Lakhs)** is perfect for transit seekers and tighter budgets.`;
    } else if (lower.includes('family') || lower.includes('children') || lower.includes('school')) {
      reply += `For families with children, **Aparna CyberZon** (Nallagandla) and **Rajapushpa Provincia** (Narsingi) are fantastic!
      
- **Aparna CyberZon** has Manthan International School just 0.8 km away and citizens specialty hospital within 1.1 km. It features rich play zones and internal supermarkets.
- **Rajapushpa Provincia** has Rockwell International just 1 km away and is highly secure with wide open gated walks.`;
    } else {
      reply += `I'm your **Property Decision Assistant**. You can ask me to:
- "Show me properties under ₹1 Crore"
- "Which apartment is best for families?"
- "Is My Home Bhooja worth the premium?"
- "Compare Kondapur vs Miyapur locations"
- "Recommend the best option for an investor"
      
What can I analyze for you today?`;
    }

    res.json({ reply, simulated: true });
    return;
  }

  try {
    // Compile history
    const historyFormatted = messages.slice(0, -1).map(m => `${m.sender === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n');

    const prompt = `
      You are the AI-powered Property Decision Assistant chatbot. Your goal is to guide prospective home-buyers or property investors, helping them make structured, smart real estate decisions rather than simply finding listings.
      
      Below is the context of ALL AVAILABLE PROPERTIES on our platform:
      ${propertyContext}

      THE BUYER'S PROFILE CONSTRAINTS:
      - Max Budget: ₹${profile.budget || 'Not specified'} Lakhs
      - Works WFH: ${profile.workFromHome ? 'Yes' : 'No'}
      - Kids: ${profile.hasChildren ? 'Yes' : 'No'}
      - Car Owner: ${profile.ownCar ? 'Yes' : 'No'}
      - Metro Priority: ${profile.preferMetro ? 'Yes' : 'No'}
      - Purpose: ${profile.purpose === 'investment' ? 'Investment' : 'Living'}
      - Workplace Location: ${profile.workplaceLocation || 'Not specified'}

      CHAT CONVERSATION HISTORY (IF ANY):
      ${historyFormatted}

      NEW USER MESSAGE:
      "${latestUserMessage}"

      INSTRUCTIONS:
      Answer the user's question accurately using the provided property dataset.
      - Be highly helpful, empathetic, analytical, and structured.
      - Recommend specific properties from the list above when they fit. Use bold property names.
      - Always relate your answers to their lifestyle profile if relevant (e.g. if they have children, focus on schools; if WFH, emphasize spacious study rooms).
      - Advise them on price fairness, builder reputation, and public transit connectivity.
      - Format your answer with clean Markdown (bold text, lists, and spacing). Keep it elegant and readable.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: prompt,
    });

    res.json({ reply: response.text, simulated: false });
  } catch (error: any) {
    console.error('Gemini chatbot error:', error);
    res.status(500).json({ error: 'Failed to chat with AI', details: error.message });
  }
});

// Serving Vite and Static Files setup
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    // Vite Dev Mode setup - dynamically import vite for compatibility with serverless deployments
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production serving static dist files
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Avoid listening when exported as a serverless function on Vercel
  if (!process.env.VERCEL) {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Property Decision Assistant server running on http://localhost:${PORT}`);
    });
  }
}

// Only start direct listener if not in Vercel serverless environment
if (!process.env.VERCEL) {
  startServer();
}

export default app;
