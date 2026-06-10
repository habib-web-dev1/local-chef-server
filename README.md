<div align="center">

# 🍽️ LocalChef Bazaar — Server

### _The RESTful API powering the LocalChef Bazaar platform._

[![Client Repo](https://img.shields.io/badge/GitHub-Client_Repo-181717?style=for-the-badge&logo=github)](https://github.com/habib-web-dev1/local-chef-client)
[![Server Repo](https://img.shields.io/badge/GitHub-Server_Repo-181717?style=for-the-badge&logo=github)](https://github.com/habib-web-dev1/local-chef-server)
[![Live API](https://img.shields.io/badge/🚀_Deployed_on-Vercel-black?style=for-the-badge&logo=vercel)](https://vercel.com)

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express_v5-000000?style=flat-square&logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white)
![JWT](https://img.shields.io/badge/JWT-000000?style=flat-square&logo=jsonwebtokens&logoColor=white)
![Stripe](https://img.shields.io/badge/Stripe-008CDD?style=flat-square&logo=stripe&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase_Admin-FFCA28?style=flat-square&logo=firebase&logoColor=black)

</div>

---

## ✨ About

This is the **Express.js + MongoDB** backend for LocalChef Bazaar — a platform connecting customers with local home chefs. It handles authentication, meal management, orders, payments, reviews, and admin operations through a clean RESTful API secured with JWT.

---

## 🛠️ Tech Stack

| Category       | Technology                  |
| -------------- | --------------------------- |
| Runtime        | Node.js                     |
| Framework      | Express.js v5               |
| Database       | MongoDB (Native Driver)     |
| Authentication | Firebase Admin SDK + JWT    |
| Payments       | Stripe                      |
| Middleware     | CORS, Cookie Parser, Morgan |
| Config         | dotenv                      |
| Deployment     | Vercel                      |

---

## 📡 API Routes

### 🔐 Auth — `/auth`

| Method | Endpoint       | Description        |
| ------ | -------------- | ------------------ |
| POST   | `/auth/login`  | Issue JWT on login |
| POST   | `/auth/logout` | Clear auth token   |

### 👤 Users — `/users`

| Method | Endpoint        | Description           |
| ------ | --------------- | --------------------- |
| GET    | `/users`        | Get all users (admin) |
| GET    | `/users/:email` | Get a single user     |
| POST   | `/users`        | Create new user       |
| PATCH  | `/users/:id`    | Update user info      |
| DELETE | `/users/:id`    | Delete a user (admin) |

### 🍱 Meals — `/meals`

| Method | Endpoint     | Description                  |
| ------ | ------------ | ---------------------------- |
| GET    | `/meals`     | Get all meals (with filters) |
| GET    | `/meals/:id` | Get single meal details      |
| POST   | `/meals`     | Create a new meal (chef)     |
| PUT    | `/meals/:id` | Update a meal (chef)         |
| DELETE | `/meals/:id` | Delete a meal (chef/admin)   |

### 🛒 Orders — `/orders`

| Method | Endpoint      | Description             |
| ------ | ------------- | ----------------------- |
| GET    | `/orders`     | Get orders (role-based) |
| POST   | `/orders`     | Place a new order       |
| PATCH  | `/orders/:id` | Update order status     |
| DELETE | `/orders/:id` | Cancel an order         |

### 💳 Payments — `/payment`

| Method | Endpoint                 | Description                  |
| ------ | ------------------------ | ---------------------------- |
| POST   | `/payment/create-intent` | Create Stripe payment intent |
| POST   | `/payment/confirm`       | Confirm and record payment   |

### ⭐ Reviews — `/reviews`

| Method | Endpoint           | Description            |
| ------ | ------------------ | ---------------------- |
| GET    | `/reviews/:mealId` | Get reviews for a meal |
| POST   | `/reviews`         | Submit a new review    |
| DELETE | `/reviews/:id`     | Delete a review        |

### ❤️ Favorites — `/favorites`

| Method | Endpoint             | Description               |
| ------ | -------------------- | ------------------------- |
| GET    | `/favorites/:userId` | Get user's favorite meals |
| POST   | `/favorites`         | Add a meal to favorites   |
| DELETE | `/favorites/:id`     | Remove from favorites     |

### 🛡️ Admin — `/admin`

| Method | Endpoint                | Description              |
| ------ | ----------------------- | ------------------------ |
| GET    | `/admin/stats`          | Platform-wide statistics |
| PATCH  | `/admin/users/:id/role` | Update user role         |
| GET    | `/admin/requests`       | Get all pending requests |
| PATCH  | `/admin/requests/:id`   | Approve/reject a request |

---

## 📁 Project Structure

```
local-chef-bazar-server/
├── controllers/         # Business logic (meals, orders, reviews...)
├── routes/
│   ├── auth.route.js
│   ├── users.route.js
│   ├── meals.route.js
│   ├── orders.route.js
│   ├── payment.route.js
│   ├── reviews.route.js
│   ├── favorites.route.js
│   └── admin.route.js
├── index.js             # App entry point, DB connection, middleware
├── vercel.json          # Vercel deployment config
└── .env                 # Environment variables (not committed)
```

---

## 🔒 Security

- All sensitive routes are protected with **JWT Bearer token** verification middleware
- Role-based access control for **User**, **Chef**, and **Admin** routes
- **Firebase Admin SDK** used to verify identity tokens server-side
- CORS configured to only allow requests from the trusted client origin

---

## ⚙️ Getting Started

### Prerequisites

- Node.js v18+
- A MongoDB Atlas cluster
- A Firebase project (service account key)
- A Stripe account

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/habib-web-dev1/local-chef-server.git
cd local-chef-server

# 2. Install dependencies
npm install
```

### Environment Variables

Create a `.env` file in the root:

```env
PORT=5000
DATABASE_URI=your_mongodb_connection_string
ACCESS_TOKEN_SECRET=your_jwt_secret

CLIENT_URL=http://localhost:5173

STRIPE_SECRET_KEY=your_stripe_secret_key

FIREBASE_PROJECT_ID=your_firebase_project_id
FIREBASE_PRIVATE_KEY=your_firebase_private_key
FIREBASE_CLIENT_EMAIL=your_firebase_client_email
```

### Run Locally

```bash
npm start
```

The server will be running at `http://localhost:5000`

> Health check: `GET /` → responds with `LocalChefBazaar Server is running!`

---

## 🗃️ Database Collections

The server uses a single MongoDB database `LocalChefBazaarDB` with the following collections:

| Collection  | Purpose                            |
| ----------- | ---------------------------------- |
| `users`     | Registered user accounts and roles |
| `meals`     | Meal listings created by chefs     |
| `orders`    | Customer orders                    |
| `reviews`   | Meal reviews and ratings           |
| `favorites` | User's favorited meals             |
| `requests`  | Meal/chef approval requests        |

---

## 🔗 Related

- 💻 **Client Repository:** [local-chef-client](https://github.com/habib-web-dev1/local-chef-client)
- 🌐 **Live Site:** [local-chef-client.vercel.app](https://local-chef-client.vercel.app)

---

<div align="center">
  Made with ❤️ by <a href="https://github.com/habib-web-dev1">habib-web-dev1</a>
</div>
